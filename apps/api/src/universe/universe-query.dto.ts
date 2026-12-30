import { Transform, type TransformFnParams } from 'class-transformer';
import {
  IsOptional,
  IsUUID,
  IsInt,
  IsIn,
  Min,
  Max,
  IsString,
  MaxLength,
  Matches,
} from 'class-validator';
import type { MediaType } from '@cinesphere/shared';

function integer({ value }: TransformFnParams): number {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
}

export class UniverseVersionQuery {
  @IsOptional() @IsUUID() version?: string;
}

export class UniverseQuery extends UniverseVersionQuery {
  @Transform(integer) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page = 1;
  @Transform(integer) @IsInt() @Min(1) @Max(500) limit = 100;
  @IsOptional() @Transform(integer) @IsInt() @Min(0) @Max(2147483647) cluster?: number;
  @IsOptional() @IsIn(['movie', 'tv']) mediaType?: MediaType;
  @IsOptional() @IsString() @MaxLength(100) genre?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional()
  @IsString()
  @MaxLength(150)
  @Matches(/^-?\d+(?:\.\d+)?(?:,-?\d+(?:\.\d+)?){3}$/)
  bbox?: string;
}
