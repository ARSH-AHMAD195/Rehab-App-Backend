import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { MedicalProfileResponseDoc } from '../common/response-docs';
import { ROLES } from '../common/constants';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../users/auth-user';
import { UsersService } from '../users/users.service';
import { UpdateMedicalProfileDto } from './medical-profile.dto';
import { AdviceHistoryResponse, MedicalProfileResponse, MedicalProfilesService } from './medical-profiles.service';

class AdviceByDoc {
  @ApiProperty({ example: 'Dr Meera Nair' }) name!: string;
}
class AdviceHistoryItemDoc {
  @ApiProperty({ type: String, nullable: true, description: 'The text as saved; null when that save cleared it' }) advice!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '2026-11-27T10:15:00+05:30' }) at!: string | null;
  @ApiProperty({ type: AdviceByDoc, nullable: true, description: 'null for advice saved before history was kept' }) by!: AdviceByDoc | null;
}
class AdviceHistoryDoc {
  @ApiProperty({ type: [AdviceHistoryItemDoc] }) items!: AdviceHistoryItemDoc[];
}

/**
 * The patient's own medical profile.
 *
 * Registered BEFORE PatientMedicalProfileController (see the module): both
 * match /patients/<x>/medical-profile, and "me" must not be read as a
 * patient id.
 */
@ApiTags('Medical profile')
@ApiBearerAuth()
@Roles(ROLES.PATIENT)
@Controller('patients/me/medical-profile')
export class MyMedicalProfileController {
  constructor(
    private readonly users: UsersService,
    private readonly profiles: MedicalProfilesService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'My medical profile', description: 'Every field null and version 0 until first saved.' })
  @ApiOkResponse({ type: MedicalProfileResponseDoc })
  async get(@CurrentUser() patient: AuthUser): Promise<MedicalProfileResponse> {
    return this.profiles.get((await this.users.model.findById(patient.id).exec())!);
  }

  @Get('advice-history')
  @ApiOperation({ summary: "My doctors' advice, every save, newest first (issue #29)" })
  @ApiOkResponse({ type: AdviceHistoryDoc })
  async adviceHistory(@CurrentUser() patient: AuthUser): Promise<AdviceHistoryResponse> {
    return this.profiles.adviceHistoryOf(patient, (await this.users.model.findById(patient.id).exec())!);
  }

  @Patch()
  @ApiOperation({
    summary: 'Update my medical profile',
    description: 'Send only changed fields plus the version you read. 409 CONCURRENT_UPDATE if someone saved first.',
  })
  @ApiOkResponse({ type: MedicalProfileResponseDoc })
  async update(@CurrentUser() patient: AuthUser, @Body() body: UpdateMedicalProfileDto): Promise<MedicalProfileResponse> {
    return this.profiles.update(patient, (await this.users.model.findById(patient.id).exec())!, body);
  }
}

/** A linked patient's medical profile, for doctors. Admins have no access. */
@ApiTags('Medical profile')
@ApiBearerAuth()
@Roles(ROLES.DOCTOR)
@Controller('patients/:patientId/medical-profile')
export class PatientMedicalProfileController {
  constructor(
    private readonly users: UsersService,
    private readonly profiles: MedicalProfilesService,
  ) {}

  @Get()
  @ApiOperation({ summary: "A linked patient's medical profile", description: 'Each read is audited.' })
  @ApiOkResponse({ type: MedicalProfileResponseDoc })
  async get(@CurrentUser() doctor: AuthUser, @Param('patientId') patientId: string): Promise<MedicalProfileResponse> {
    const patient = await this.users.getPatientFor(doctor, patientId);
    return this.profiles.getAsDoctor(doctor, patient);
  }

  @Get('advice-history')
  @ApiOperation({
    summary: "Every save of a patient's advice, newest first (issue #29)",
    description: 'One entry per save, including a save that cleared it (advice: null). Audited like the profile.',
  })
  @ApiOkResponse({ type: AdviceHistoryDoc })
  async adviceHistory(@CurrentUser() doctor: AuthUser, @Param('patientId') patientId: string): Promise<AdviceHistoryResponse> {
    const patient = await this.users.getPatientFor(doctor, patientId);
    return this.profiles.adviceHistoryOf(doctor, patient);
  }

  @Patch()
  @ApiOperation({ summary: "Update a linked patient's medical profile" })
  @ApiOkResponse({ type: MedicalProfileResponseDoc })
  async update(
    @CurrentUser() doctor: AuthUser,
    @Param('patientId') patientId: string,
    @Body() body: UpdateMedicalProfileDto,
  ): Promise<MedicalProfileResponse> {
    const patient = await this.users.getPatientFor(doctor, patientId);
    return this.profiles.update(doctor, patient, body);
  }
}
