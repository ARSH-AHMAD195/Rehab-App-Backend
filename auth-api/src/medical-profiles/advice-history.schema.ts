import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * One save of a patient's advice (issue #29): the medical profile's
 * `patientAdvice` keeps only the latest, this keeps every one, so doctors and
 * the patient can see past advice by date. Written in the same transaction as
 * the profile change, so the two can't disagree. Never edited or deleted.
 */
@Schema({ collection: 'adviceHistory', timestamps: false })
export class AdviceHistoryEntry {
  @Prop({ type: Types.ObjectId, required: true })
  patientId!: Types.ObjectId;

  /** The text as saved; null when that save cleared it. */
  @Prop({ type: String, default: null })
  advice!: string | null;

  @Prop({ type: Date, required: true })
  at!: Date;

  /**
   * Who saved it, with their name at the time, so the history reads right
   * after a rename. Null for advice saved before history was kept.
   */
  @Prop({ type: { id: Types.ObjectId, role: String, name: String }, default: null, _id: false })
  by!: { id: Types.ObjectId; role: string; name: string } | null;
}

export type AdviceHistoryDocument = HydratedDocument<AdviceHistoryEntry>;
export const AdviceHistorySchema = SchemaFactory.createForClass(AdviceHistoryEntry);
AdviceHistorySchema.index({ patientId: 1, at: -1, _id: -1 });
