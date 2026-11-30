import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ROLES } from '../common/constants';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { AuthUser } from '../users/users.service';
import { FoodReferenceDto, FoodReferenceListResponse, FoodReferenceResponse } from './food-reference.dto';
import { FoodReferenceService } from './food-reference.service';

/** The food list, for doctors filling in a food's calories and protein (issue #32). */
@ApiTags('Food list')
@ApiBearerAuth()
@Roles(ROLES.DOCTOR, ROLES.ADMIN)
@Controller('food-reference')
export class FoodReferenceController {
  constructor(private readonly foods: FoodReferenceService) {}

  @Get()
  @ApiOperation({ summary: 'The food list with calories and protein per serving', description: 'By group, then in the order added.' })
  @ApiOkResponse({ type: FoodReferenceListResponse })
  list(): Promise<{ data: FoodReferenceResponse[] }> {
    return this.foods.list();
  }
}

/** Keeping the food list up to date. Saved diet plans keep their own values. */
@ApiTags('Food list')
@ApiBearerAuth()
@Roles(ROLES.ADMIN)
@Controller('admin/food-reference')
export class AdminFoodReferenceController {
  constructor(private readonly foods: FoodReferenceService) {}

  @Post()
  @ApiOperation({ summary: 'Add a food', description: 'Audited. 409 FOOD_ALREADY_EXISTS for a name already in the list (any case).' })
  @ApiOkResponse({ type: FoodReferenceResponse })
  @ApiConflictResponse({ description: 'FOOD_ALREADY_EXISTS' })
  create(@CurrentUser() admin: AuthUser, @Body() body: FoodReferenceDto): Promise<FoodReferenceResponse> {
    return this.foods.create(admin, body);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Change a food', description: 'Send the whole food. Saved diet plans are not changed. Audited.' })
  @ApiOkResponse({ type: FoodReferenceResponse })
  @ApiConflictResponse({ description: 'FOOD_ALREADY_EXISTS' })
  update(@CurrentUser() admin: AuthUser, @Param('id') id: string, @Body() body: FoodReferenceDto): Promise<FoodReferenceResponse> {
    return this.foods.update(admin, id, body);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a food', description: 'Saved diet plans that used its values keep them. Audited.' })
  @ApiNoContentResponse()
  remove(@CurrentUser() admin: AuthUser, @Param('id') id: string): Promise<void> {
    return this.foods.remove(admin, id);
  }
}
