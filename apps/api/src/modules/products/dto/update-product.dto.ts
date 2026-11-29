import { PartialType } from '@nestjs/mapped-types';
import { IsInt, Min, ValidateIf } from 'class-validator';
import { CreateProductDto } from './create-product.dto';

export class UpdateProductDto extends PartialType(CreateProductDto) {
  /**
   * Stock the admin form was loaded with. Required whenever `stockQuantity`
   * is sent so stale forms cannot silently overwrite concurrent stock changes.
   */
  @ValidateIf((o: UpdateProductDto) => o.stockQuantity !== undefined)
  @IsInt()
  @Min(0)
  expectedStockQuantity?: number;
}
