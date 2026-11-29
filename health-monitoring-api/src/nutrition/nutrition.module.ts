import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MealLog, MealLogSchema, PatientDietPlan, PatientDietPlanSchema } from './nutrition.schema';
import { NutritionService } from './nutrition.service';
import { DoctorNutritionController, MeNutritionController } from './nutrition.controller';
import { FoodReference, FoodReferenceSchema } from './food-reference.schema';
import { FoodReferenceService } from './food-reference.service';
import { AdminFoodReferenceController, FoodReferenceController } from './food-reference.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PatientDietPlan.name, schema: PatientDietPlanSchema },
      { name: MealLog.name, schema: MealLogSchema },
      { name: FoodReference.name, schema: FoodReferenceSchema },
    ]),
  ],
  controllers: [MeNutritionController, DoctorNutritionController, FoodReferenceController, AdminFoodReferenceController],
  providers: [NutritionService, FoodReferenceService],
})
export class NutritionModule {}
