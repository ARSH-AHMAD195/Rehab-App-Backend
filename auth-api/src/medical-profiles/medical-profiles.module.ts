import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MedicalProfilesService } from './medical-profiles.service';
import { MyMedicalProfileController, PatientMedicalProfileController } from './medical-profiles.controller';
import { AdviceHistoryEntry, AdviceHistorySchema } from './advice-history.schema';

/** The MedicalProfile model comes from the global UsersModule (see there). */
@Module({
  imports: [MongooseModule.forFeature([{ name: AdviceHistoryEntry.name, schema: AdviceHistorySchema }])],
  // Order matters: /patients/me/... must be matched before /patients/:patientId/...
  controllers: [MyMedicalProfileController, PatientMedicalProfileController],
  providers: [MedicalProfilesService],
})
export class MedicalProfilesModule {}
