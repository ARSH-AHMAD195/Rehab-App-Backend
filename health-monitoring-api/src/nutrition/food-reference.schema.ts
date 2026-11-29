import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * One food in the reference list doctors pick from when giving foods their
 * own calories and protein (issue #32) - the AIIMS Bhopal values to start
 * with. Admins add, change and remove foods. Diet plans keep their own copy of
 * the values, so changing or removing a food here never changes a saved plan.
 */
@Schema({ collection: 'foodReference', timestamps: true })
export class FoodReference {
  @Prop({ required: true })
  group!: string;

  @Prop({ required: true })
  name!: string;

  /** Lower-cased name: what makes names unique, whatever the case. */
  @Prop({ required: true, unique: true })
  nameKey!: string;

  @Prop({ required: true })
  serving!: string;

  @Prop({ required: true })
  kcal!: number;

  @Prop({ required: true })
  proteinG!: number;

  /** Keeps the list in the order foods were added within each group. */
  @Prop({ required: true })
  position!: number;

  createdAt!: Date;
  updatedAt!: Date;
}

export type FoodReferenceDocument = HydratedDocument<FoodReference>;
export const FoodReferenceSchema = SchemaFactory.createForClass(FoodReference);
FoodReferenceSchema.index({ group: 1, position: 1 });
