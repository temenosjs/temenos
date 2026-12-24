import { Type } from 'class-transformer'
import { IsInt, IsNotEmpty, IsOptional, IsString, Min } from 'class-validator'

export class LoansQuery {
  @Type(() => Number)
  @IsInt()
  loans!: number
}
export class PageQuery {
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  page = 1
}
export class LoanBody {
  @IsString()
  @IsNotEmpty()
  title!: string

  @IsInt()
  @Min(1)
  days!: number
}
