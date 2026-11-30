import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { DateTime } from 'luxon';
import { Model, Types } from 'mongoose';
import { AUDIT_ACTIONS, DETAIL_CODES, ROLES, Role } from '../common/constants';
import {
  ConcurrentUpdateException,
  ErrorDetail,
  ForbiddenRoleException,
  ValidationFailedException,
} from '../common/api.exception';
import { TransactionRunner } from '../common/mongo/transaction.runner';
import { DEFAULT_DISPLAY_TIME_ZONE, toLocalIso, todayIn } from '../common/time';
import { ageOn, bmiOf, daysUntil } from './derived';
import { AuditService } from '../audit/audit.service';
import { UserDocument } from '../users/user.schema';
import {
  DOCTOR_ONLY_FIELDS,
  DOCTOR_WRITTEN_FIELDS,
  MEDICAL_FIELDS,
  MedicalField,
  MedicalProfile,
  MedicalProfileDocument,
} from './medical-profile.schema';
import { UpdateMedicalProfileDto } from './medical-profile.dto';
import { AdviceHistoryEntry } from './advice-history.schema';

/** `name` (from the signed-in user) is kept on advice history entries. */
type Actor = { id: string; role: Role; name?: string };

export interface AdviceHistoryResponse {
  /** Newest first. */
  items: { advice: string | null; at: string | null; by: { name: string } | null }[];
}

export type MedicalProfileResponse = Record<MedicalField, unknown> & {
  patientId: string;
  /** Worked out by the API (see derived.ts); read-only, null when an input is missing. */
  age: number | null;
  bmi: number | null;
  daysToSurgery: number | null;
  version: number;
  updatedAt: string | null;
  updatedBy: { id: string; role: string } | null;
};

/**
 * v1.0 Medical profile. The patient and their linked doctors read and edit
 * it; every change is audited with old and new values, and a doctor's read is
 * audited too.
 */
@Injectable()
export class MedicalProfilesService {
  constructor(
    @InjectModel(MedicalProfile.name) private readonly model: Model<MedicalProfile>,
    @InjectModel(AdviceHistoryEntry.name) private readonly adviceHistory: Model<AdviceHistoryEntry>,
    private readonly audit: AuditService,
    private readonly tx: TransactionRunner,
  ) {}

  /** The patient's own read: without the doctors' notes. */
  async get(patient: UserDocument): Promise<MedicalProfileResponse> {
    const profile = await this.model.findOne({ patientId: patient._id }).exec();
    return this.toResponse(patient, profile, ROLES.PATIENT);
  }

  /** A doctor's read: audited first, and a failed audit fails the call (500). */
  async getAsDoctor(doctor: Actor, patient: UserDocument): Promise<MedicalProfileResponse> {
    await this.audit.record({
      actor: doctor,
      action: AUDIT_ACTIONS.MEDICAL_PROFILE_VIEWED,
      patientId: patient._id,
      resourceId: String(patient._id),
    });
    const profile = await this.model.findOne({ patientId: patient._id }).exec();
    return this.toResponse(patient, profile, doctor.role);
  }

  async update(
    actor: Actor,
    patient: UserDocument,
    dto: UpdateMedicalProfileDto,
  ): Promise<MedicalProfileResponse> {
    this.assertDates(dto, patient);
    if (actor.role === ROLES.PATIENT && DOCTOR_WRITTEN_FIELDS.some((field) => dto[field] !== undefined)) {
      throw new ForbiddenRoleException(`Only doctors can change ${DOCTOR_WRITTEN_FIELDS.join(', ')}`);
    }

    const current = await this.model.findOne({ patientId: patient._id }).exec();
    if ((current?.version ?? 0) !== dto.version) {
      throw new ConcurrentUpdateException('The medical profile was changed by someone else. Reload and retry.');
    }

    // Drop unchanged fields: re-sending the same body is a no-op.
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const field of MEDICAL_FIELDS) {
      if (dto[field] === undefined) continue;
      const next = this.plain(dto[field]);
      const was = this.plain(current?.[field] ?? null);
      if (JSON.stringify(next) === JSON.stringify(was)) continue;
      before[field] = was;
      after[field] = next;
    }
    if (!Object.keys(after).length) return this.toResponse(patient, current, actor.role);

    const updatedBy = { id: new Types.ObjectId(actor.id), role: actor.role };
    const saved = await this.tx.run(async (session) => {
      let doc: MedicalProfileDocument | null;
      if (dto.version === 0) {
        // First save. A concurrent first save trips the unique index on
        // patientId, which the filter reports as CONCURRENT_UPDATE.
        [doc] = await this.model.create([{ patientId: patient._id, ...after, version: 1, updatedBy }], { session });
      } else {
        doc = await this.model
          .findOneAndUpdate(
            { patientId: patient._id, version: dto.version },
            { $set: { ...after, updatedBy }, $inc: { version: 1 } },
            { new: true, session },
          )
          .exec();
        if (!doc) {
          throw new ConcurrentUpdateException('The medical profile was changed by someone else. Reload and retry.');
        }
      }

      if ('patientAdvice' in after) {
        const at = new Date();
        const entries: Partial<AdviceHistoryEntry>[] = [];
        // Advice saved before history was kept goes in first, so it isn't lost.
        const hadAdvice = before.patientAdvice !== null && before.patientAdvice !== undefined;
        if (hadAdvice && !(await this.adviceHistory.exists({ patientId: patient._id }).session(session))) {
          entries.push({ patientId: patient._id, advice: before.patientAdvice as string, at: current?.updatedAt ?? at, by: null });
        }
        entries.push({
          patientId: patient._id,
          advice: (after.patientAdvice as string | null) ?? null,
          at,
          by: { id: new Types.ObjectId(actor.id), role: actor.role, name: actor.name ?? '' },
        });
        await this.adviceHistory.insertMany(entries, { session });
      }

      await this.audit.record(
        {
          actor,
          action: AUDIT_ACTIONS.MEDICAL_PROFILE_UPDATED,
          patientId: patient._id,
          resourceId: String(doc._id),
          before,
          after,
        },
        session,
      );
      return doc;
    }, 0);

    return this.toResponse(patient, saved, actor.role);
  }

  /**
   * Every save of the patient's advice, newest first (issue #29). Doctors and
   * the patient alike; a doctor's read is audited, like the profile. Advice
   * saved before history was kept shows as one entry with `by: null`.
   */
  async adviceHistoryOf(reader: Actor, patient: UserDocument): Promise<AdviceHistoryResponse> {
    if (reader.role !== ROLES.PATIENT) {
      await this.audit.record({
        actor: reader,
        action: AUDIT_ACTIONS.MEDICAL_PROFILE_VIEWED,
        patientId: patient._id,
        resourceId: String(patient._id),
      });
    }
    const rows = await this.adviceHistory.find({ patientId: patient._id }).sort({ at: -1, _id: -1 }).limit(500).lean();
    const zone = patient.timeZone;
    if (!rows.length) {
      const profile = await this.model.findOne({ patientId: patient._id }, { patientAdvice: 1, updatedAt: 1 }).lean();
      return {
        items: profile?.patientAdvice ? [{ advice: profile.patientAdvice, at: toLocalIso(profile.updatedAt, zone), by: null }] : [],
      };
    }
    return {
      items: rows.map((row) => ({
        advice: row.advice ?? null,
        at: toLocalIso(row.at, zone),
        by: row.by?.name ? { name: row.by.name } : null,
      })),
    };
  }

  /**
   * Calendar checks the DTO can't do: real dates, a birth date in the past,
   * age 0-120, and a last chemo date that isn't in the patient's future.
   */
  private assertDates(dto: UpdateMedicalProfileDto, patient: UserDocument): void {
    const details: ErrorDetail[] = [];
    for (const field of ['dateOfBirth', 'plannedSurgeryDate', 'programmeStartDate', 'lastChemoDate', 'smokingQuitDate', 'lastMiOrStentDate'] as const) {
      const value = dto[field];
      if (value && !DateTime.fromISO(value).isValid) {
        details.push({ field, code: DETAIL_CODES.WRONG_SHAPE, issue: 'is not a real calendar date' });
      }
    }
    if (dto.dateOfBirth && DateTime.fromISO(dto.dateOfBirth).isValid) {
      const born = DateTime.fromISO(dto.dateOfBirth);
      const today = DateTime.now().startOf('day');
      if (born > today || born < today.minus({ years: 120 })) {
        details.push({ field: 'dateOfBirth', code: DETAIL_CODES.OUT_OF_RANGE, issue: 'must be in the past, age 0-120' });
      }
    }
    for (const field of ['lastChemoDate', 'smokingQuitDate', 'lastMiOrStentDate'] as const) {
      const value = dto[field];
      if (value && DateTime.fromISO(value).isValid && value > this.today(patient)) {
        details.push({ field, code: DETAIL_CODES.OUT_OF_RANGE, issue: 'cannot be in the future' });
      }
    }
    if (details.length) throw new ValidationFailedException(details);
  }

  /** The patient's own calendar date. */
  private today(patient: UserDocument): string {
    return todayIn(patient.timeZone || DEFAULT_DISPLAY_TIME_ZONE);
  }

  /** Strips class instances and Mongoose wrappers, for comparing and storing. */
  private plain(value: unknown): unknown {
    return value === null || value === undefined ? null : JSON.parse(JSON.stringify(value));
  }

  /** `reader` is who gets it: a patient never gets the doctor-only fields, not even as null. */
  private toResponse(patient: UserDocument, profile: MedicalProfileDocument | null, reader: Role): MedicalProfileResponse {
    const shown = reader === ROLES.PATIENT ? MEDICAL_FIELDS.filter((field) => !DOCTOR_ONLY_FIELDS.includes(field)) : MEDICAL_FIELDS;
    const fields = Object.fromEntries(
      shown.map((field) => [field, this.plain(profile?.[field] ?? null)]),
    ) as Record<MedicalField, unknown>;
    const today = this.today(patient);

    return {
      patientId: String(patient._id),
      ...fields,
      age: ageOn(profile?.dateOfBirth, today),
      bmi: bmiOf(profile?.onboardingWeightKg, profile?.heightCm),
      daysToSurgery: daysUntil(profile?.plannedSurgeryDate, today),
      version: profile?.version ?? 0,
      updatedAt: toLocalIso(profile?.updatedAt, patient.timeZone),
      updatedBy: profile?.updatedBy
        ? { id: String(profile.updatedBy.id), role: profile.updatedBy.role }
        : null,
    };
  }
}
