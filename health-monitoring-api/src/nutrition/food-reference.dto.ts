import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsNumber, IsString, Max, MaxLength, Min } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** POST /admin/food-reference and PUT /admin/food-reference/:id: the whole food. */
export class FoodReferenceDto {
  @ApiProperty({ example: 'Cereals' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  group!: string;

  @ApiProperty({ example: 'Roti (atta)', description: 'Unique in the list, whatever the case (409 FOOD_ALREADY_EXISTS).' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name!: string;

  @ApiProperty({ example: '1 medium (30 g)' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  serving!: string;

  @ApiProperty({ example: 80, minimum: 0, maximum: 5000 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(5000)
  kcal!: number;

  @ApiProperty({ example: 3, minimum: 0, maximum: 500 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(500)
  proteinG!: number;
}

export class FoodReferenceResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Cereals' }) group!: string;
  @ApiProperty({ example: 'Roti (atta)' }) name!: string;
  @ApiProperty({ example: '1 medium (30 g)' }) serving!: string;
  @ApiProperty({ example: 80 }) kcal!: number;
  @ApiProperty({ example: 3 }) proteinG!: number;
}

export class FoodReferenceListResponse {
  @ApiProperty({ type: [FoodReferenceResponse], description: 'By group, then in the order added' }) data!: FoodReferenceResponse[];
}
