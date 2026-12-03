import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { AUDIT_ACTIONS } from '../common/constants';
import { FoodAlreadyExistsException, NotFoundException } from '../common/api.exception';
import { TransactionRunner } from '../common/mongo/transaction.runner';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../users/users.service';
import { FoodReference, FoodReferenceDocument } from './food-reference.schema';
import { FoodReferenceDto, FoodReferenceResponse } from './food-reference.dto';
import { FOOD_REFERENCE_SEED, FoodSeed } from './food-reference.seed';

const isDuplicateKey = (error: unknown) => (error as { code?: number })?.code === 11000;

/** Where foods doctors add through a diet plan go in the list (issue #34). */
export const DOCTOR_FOOD_GROUP = 'Added by doctors';

/** The list's text limits, the same as FoodReferenceDto's. */
const FOOD_LIMITS = { NAME: 80, SERVING: 60 } as const;

/**
 * The food list (issue #32): doctors read it to fill in a food's calories and
 * protein; admins keep it up to date. Every change is audited with the food
 * before and after. Saved diet plans keep their own copy of the values, so
 * nothing here ever changes a plan.
 */
@Injectable()
export class FoodReferenceService {
  constructor(
    @InjectModel(FoodReference.name) private readonly model: Model<FoodReference>,
    private readonly audit: AuditService,
    private readonly tx: TransactionRunner,
  ) {}

  /** The unique index on the name is what catches two admins adding the same food at once. */
  async onModuleInit(): Promise<void> {
    await this.model.init();
    await this.seedIfEmpty();
  }

  /**
   * Loads the AIIMS Bhopal list into an empty food list (first start). A list
   * with anything in it is left alone, so admins' changes stay. Two instances
   * starting at once: the unique name index lets each food in once.
   */
  async seedIfEmpty(): Promise<void> {
    if (await this.model.exists({})) return;
    try {
      await this.model.insertMany(
        FOOD_REFERENCE_SEED.map((food, i) => ({ ...fields(food), position: i + 1 })),
        { ordered: false },
      );
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }
  }

  /**
   * Groups in the order they first appear (Breakfast, Main meal, ...), and
   * within a group the order foods were added: a food added later still sits
   * with its group.
   */
  async list(): Promise<{ data: FoodReferenceResponse[] }> {
    const rows = await this.model.find().sort({ position: 1, _id: 1 }).exec();
    const groupOrder = new Map<string, number>();
    rows.forEach((row) => groupOrder.has(row.group) || groupOrder.set(row.group, groupOrder.size));
    const sorted = [...rows].sort((a, b) => groupOrder.get(a.group)! - groupOrder.get(b.group)!);
    return { data: sorted.map(toResponse) };
  }

  async create(admin: AuthUser, dto: FoodReferenceDto): Promise<FoodReferenceResponse> {
    const last = await this.model.findOne().sort({ position: -1 }).select({ position: 1 }).lean();
    return this.saving(dto.name, () =>
      this.tx.run(async (session) => {
        const [doc] = await this.model.create([{ ...fields(dto), position: (last?.position ?? 0) + 1 }], { session });
        await this.record(admin, doc, null, toResponse(doc), session);
        return toResponse(doc);
      }, 0),
    );
  }

  async update(admin: AuthUser, id: string, dto: FoodReferenceDto): Promise<FoodReferenceResponse> {
    return this.saving(dto.name, () =>
      this.tx.run(async (session) => {
        const before = await this.findOrThrow(id, session);
        const after = await this.model.findOneAndUpdate({ _id: before._id }, { $set: fields(dto) }, { new: true, session }).exec();
        const beforeResponse = toResponse(before);
        const afterResponse = toResponse(after!);
        if (JSON.stringify(beforeResponse) !== JSON.stringify(afterResponse)) {
          await this.record(admin, after!, beforeResponse, afterResponse, session);
        }
        return afterResponse;
      }, 0),
    );
  }

  /** Each listed food's values, by lower-cased name: for filling in a plan's foods (issue #34). */
  async valuesByName(): Promise<Map<string, { kcal: number; proteinG: number }>> {
    const rows = await this.model.find({}, { nameKey: 1, kcal: 1, proteinG: 1 }).lean();
    return new Map(rows.map((row) => [row.nameKey, { kcal: row.kcal, proteinG: row.proteinG }]));
  }

  /**
   * A doctor's new foods (issue #34): every food they saved in a plan, with
   * values, that the list doesn't have yet goes in under DOCTOR_FOOD_GROUP,
   * with its quantity as the serving. A listed food is never changed. Foods
   * whose name or quantity is too long for the list's limits are left out.
   * Returns the names added. Each addition is audited as the doctor's.
   */
  async addFromPlan(doctor: AuthUser, foods: { name: string; serving: string; kcal: number; proteinG: number }[]): Promise<string[]> {
    const listed = await this.valuesByName();
    const fresh = new Map<string, FoodSeed>();
    for (const food of foods) {
      const name = food.name.trim();
      const serving = food.serving.trim();
      const key = name.toLowerCase();
      if (!name || name.length > FOOD_LIMITS.NAME || !serving || serving.length > FOOD_LIMITS.SERVING) continue;
      if (listed.has(key) || fresh.has(key)) continue;
      fresh.set(key, { group: DOCTOR_FOOD_GROUP, name, serving, kcal: food.kcal, proteinG: food.proteinG });
    }

    const added: string[] = [];
    for (const food of fresh.values()) {
      const last = await this.model.findOne().sort({ position: -1 }).select({ position: 1 }).lean();
      try {
        await this.tx.run(async (session) => {
          const [doc] = await this.model.create([{ ...fields(food), position: (last?.position ?? 0) + 1 }], { session });
          await this.record(doctor, doc, null, toResponse(doc), session);
        }, 0);
        added.push(food.name);
      } catch (error) {
        // Someone added the same food a moment ago: it's on the list, which is all we need.
        if (!isDuplicateKey(error)) throw error;
      }
    }
    return added;
  }

  /** Removes it from the list. Diet plans that used its values keep them. */
  async remove(admin: AuthUser, id: string): Promise<void> {
    await this.tx.run(async (session) => {
      const before = await this.findOrThrow(id, session);
      await this.model.deleteOne({ _id: before._id }, { session });
      await this.record(admin, before, toResponse(before), null, session);
    });
  }

  private async saving<T>(name: string, save: () => Promise<T>): Promise<T> {
    try {
      return await save();
    } catch (error) {
      if (isDuplicateKey(error)) throw new FoodAlreadyExistsException(name);
      throw error;
    }
  }

  private async findOrThrow(id: string, session: ClientSession): Promise<FoodReferenceDocument> {
    const doc = Types.ObjectId.isValid(id) ? await this.model.findById(id).session(session).exec() : null;
    if (!doc) throw new NotFoundException('Food not found');
    return doc;
  }

  private record(
    admin: AuthUser,
    doc: FoodReferenceDocument,
    before: FoodReferenceResponse | null,
    after: FoodReferenceResponse | null,
    session: ClientSession,
  ): Promise<void> {
    return this.audit.record(
      { actor: admin, action: AUDIT_ACTIONS.FOOD_REFERENCE_CHANGED, resourceId: String(doc._id), before, after },
      session,
    );
  }
}

function fields(dto: FoodReferenceDto | FoodSeed) {
  return { group: dto.group, name: dto.name, nameKey: dto.name.toLowerCase(), serving: dto.serving, kcal: dto.kcal, proteinG: dto.proteinG };
}

function toResponse(doc: FoodReference & { _id: unknown }): FoodReferenceResponse {
  return { id: String(doc._id), group: doc.group, name: doc.name, serving: doc.serving, kcal: doc.kcal, proteinG: doc.proteinG };
}
