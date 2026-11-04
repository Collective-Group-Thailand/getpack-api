import { PageQuery } from '@common/pagination/pagination.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { QUESTION_KINDS, SURVEY_TRIGGERS } from './surveys';

/** In-app surveys (API-CHANGES-P2.md "Surveys", D-491). Texts on the store come in the request language. */

export class SurveyOptionViewDto {
  @ApiProperty({ example: 'as_expected' })
  key!: string;

  @ApiProperty({ example: 'ตรงตามที่คาด' })
  label!: string;
}

export class SurveyQuestionViewDto {
  @ApiProperty({ example: 'overall' })
  key!: string;

  @ApiProperty({ enum: QUESTION_KINDS, enumName: 'SurveyQuestionKind', example: 'rating' })
  kind!: string;

  @ApiProperty({ example: 'ความพึงพอใจโดยรวม' })
  label!: string;

  @ApiProperty({ example: true })
  required!: boolean;

  @ApiPropertyOptional({ type: [SurveyOptionViewDto], description: '`single` and `multi` only' })
  options?: SurveyOptionViewDto[];

  @ApiPropertyOptional({ type: 'integer', example: 1, description: '`rating` only' })
  min?: number;

  @ApiPropertyOptional({ type: 'integer', example: 5, description: '`rating` only' })
  max?: number;

  @ApiPropertyOptional({ type: 'integer', example: 500, description: '`text` only' })
  maxLength?: number;
}

export class SurveyInstanceDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000d0001' })
  id!: string;

  @ApiProperty({ enum: SURVEY_TRIGGERS, enumName: 'SurveyTrigger', example: 'post_delivery' })
  trigger!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'OR-2610-0042',
    description: 'The delivered order (post-delivery only)',
  })
  orderCode!: string | null;

  @ApiProperty({
    enum: ['open', 'seen', 'completed', 'dismissed', 'expired'],
    enumName: 'SurveyInstanceStatus',
    example: 'open',
  })
  status!: string;

  @ApiProperty({ format: 'date-time', example: '2026-12-04T08:00:00+07:00' })
  expiresAt!: string;

  @ApiProperty({
    type: 'integer',
    example: 8,
    description: 'Points for answering (THB 20); 0 when the survey has no reward or the D-476 cap is reached',
  })
  rewardPoints!: number;

  @ApiProperty({ example: 'คำสั่งซื้อล่าสุดเป็นอย่างไรบ้าง' })
  title!: string;

  @ApiProperty({ type: [SurveyQuestionViewDto] })
  questions!: SurveyQuestionViewDto[];
}

export class SurveyEnvelopeDto {
  @ApiProperty({ type: SurveyInstanceDto, nullable: true })
  survey!: SurveyInstanceDto | null;
}

export const SURVEY_EXAMPLE: SurveyInstanceDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000d0001',
  trigger: 'post_delivery',
  orderCode: 'OR-2610-0042',
  status: 'open',
  expiresAt: '2026-12-04T08:00:00+07:00',
  rewardPoints: 8,
  title: 'คำสั่งซื้อล่าสุดเป็นอย่างไรบ้าง',
  questions: [
    { key: 'overall', kind: 'rating', label: 'ความพึงพอใจโดยรวม', min: 1, max: 5, required: true },
    {
      key: 'quality',
      kind: 'single',
      label: 'คุณภาพงานพิมพ์ตรงกับที่คาดไหม',
      options: [
        { key: 'better', label: 'ดีกว่าที่คาด' },
        { key: 'as_expected', label: 'ตรงตามที่คาด' },
        { key: 'worse', label: 'ต่ำกว่าที่คาด' },
      ],
      required: true,
    },
    {
      key: 'improve',
      kind: 'multi',
      label: 'อยากให้เราปรับปรุงเรื่องใด',
      options: [
        { key: 'lead_time', label: 'ระยะเวลาผลิต' },
        { key: 'price', label: 'ราคา' },
        { key: 'design', label: 'การออกแบบ' },
      ],
      required: false,
    },
    { key: 'comment', kind: 'text', label: 'อยากบอกอะไรเพิ่มเติม', maxLength: 500, required: false },
  ],
};

export class SubmitSurveyDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { overall: 5, quality: 'as_expected', improve: ['lead_time'], comment: '' },
    description:
      'Answers by question key: an integer for `rating`, an option key for `single`, option keys for ' +
      '`multi`, a string for `text`',
  })
  @IsObject()
  answers!: Record<string, unknown>;
}

export class SurveySubmittedDto {
  @ApiProperty({ enum: ['completed'], enumName: 'SurveySubmittedStatus', example: 'completed' })
  status!: string;

  @ApiProperty({
    type: 'integer',
    example: 8,
    description: 'Points written (0 without a reward or over the cap)',
  })
  rewardPoints!: number;
}

// --- admin -------------------------------------------------------------------------------------------------------

export class LocalLabelDto {
  @ApiProperty({ example: 'ความพึงพอใจโดยรวม', maxLength: 200 })
  @IsString()
  @MaxLength(200)
  th!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'Overall satisfaction', maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  en?: string | null;
}

export class SurveyOptionDto {
  @ApiProperty({ example: 'as_expected' })
  key!: string;

  @ApiProperty({ type: LocalLabelDto })
  label!: LocalLabelDto;
}

export class SurveyQuestionDto {
  @ApiProperty({ example: 'overall', pattern: '^[a-z][a-z0-9_]{0,31}$' })
  key!: string;

  @ApiProperty({ enum: QUESTION_KINDS, enumName: 'SurveyQuestionKind', example: 'rating' })
  kind!: string;

  @ApiProperty({ type: LocalLabelDto })
  label!: LocalLabelDto;

  @ApiProperty({ example: true })
  required!: boolean;

  @ApiPropertyOptional({ type: [SurveyOptionDto], description: '2–6 for `single` and `multi`' })
  options?: SurveyOptionDto[];

  @ApiPropertyOptional({ type: 'integer', example: 1 })
  min?: number;

  @ApiPropertyOptional({ type: 'integer', example: 5 })
  max?: number;

  @ApiPropertyOptional({ type: 'integer', example: 500, maximum: 500 })
  maxLength?: number;
}

export class CreateSurveyTemplateDto {
  @ApiProperty({ example: 'post_delivery_v1', pattern: '^[a-z][a-z0-9_]{2,47}$' })
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{2,47}$/)
  code!: string;

  @ApiProperty({ enum: SURVEY_TRIGGERS, enumName: 'SurveyTrigger', example: 'post_delivery' })
  @IsIn(SURVEY_TRIGGERS)
  trigger!: (typeof SURVEY_TRIGGERS)[number];

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  rewardEnabled?: boolean;

  @ApiProperty({ type: LocalLabelDto })
  @ValidateNested()
  @Type(() => LocalLabelDto)
  title!: LocalLabelDto;

  @ApiProperty({
    type: [SurveyQuestionDto],
    minItems: 3,
    maxItems: 5,
    description: 'Checked by the D-491 rules',
  })
  @IsArray()
  questions!: SurveyQuestionDto[];
}

export class UpdateSurveyTemplateDto {
  @ApiPropertyOptional({ enum: SURVEY_TRIGGERS, enumName: 'SurveyTrigger' })
  @IsOptional()
  @IsIn(SURVEY_TRIGGERS)
  trigger?: (typeof SURVEY_TRIGGERS)[number];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  rewardEnabled?: boolean;

  @ApiPropertyOptional({ type: LocalLabelDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocalLabelDto)
  title?: LocalLabelDto;

  @ApiPropertyOptional({ type: [SurveyQuestionDto] })
  @IsOptional()
  @IsArray()
  questions?: SurveyQuestionDto[];
}

export class SurveyTemplateDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000d1001' })
  id!: string;

  @ApiProperty({ example: 'post_delivery_v1' })
  code!: string;

  @ApiProperty({ type: 'integer', example: 1 })
  version!: number;

  @ApiProperty({ enum: SURVEY_TRIGGERS, enumName: 'SurveyTrigger', example: 'post_delivery' })
  trigger!: string;

  @ApiProperty({
    enum: ['draft', 'published', 'retired'],
    enumName: 'TemplateVersionStatus',
    example: 'published',
  })
  status!: string;

  @ApiProperty({ example: true })
  rewardEnabled!: boolean;

  @ApiProperty({ type: LocalLabelDto })
  title!: LocalLabelDto;

  @ApiProperty({ type: [SurveyQuestionDto] })
  questions!: SurveyQuestionDto[];

  @ApiProperty({ type: 'integer', example: 120, description: 'Instances opened' })
  opened!: number;

  @ApiProperty({ type: 'integer', example: 54, description: 'Instances completed' })
  completed!: number;

  @ApiProperty({ type: String, nullable: true, example: '45.00', description: 'completed ÷ opened, %' })
  responseRatePct!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: '2026-11-04T09:00:00+07:00' })
  publishedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true, example: null })
  retiredAt!: string | null;

  @ApiProperty({ format: 'date-time', example: '2026-11-03T09:00:00+07:00' })
  createdAt!: string;
}

export const SURVEY_TEMPLATE_EXAMPLE: SurveyTemplateDto = {
  id: '0192f3a0-7c1e-7d2a-9b1f-0000000d1001',
  code: 'post_delivery_v1',
  version: 1,
  trigger: 'post_delivery',
  status: 'published',
  rewardEnabled: true,
  title: { th: 'คำสั่งซื้อล่าสุดเป็นอย่างไรบ้าง', en: 'How was your latest order?' },
  questions: [
    {
      key: 'overall',
      kind: 'rating',
      label: { th: 'ความพึงพอใจโดยรวม', en: 'Overall satisfaction' },
      min: 1,
      max: 5,
      required: true,
    },
    {
      key: 'quality',
      kind: 'single',
      label: { th: 'คุณภาพงานพิมพ์ตรงกับที่คาดไหม', en: 'Was the print quality as expected?' },
      options: [
        { key: 'better', label: { th: 'ดีกว่าที่คาด', en: 'Better' } },
        { key: 'as_expected', label: { th: 'ตรงตามที่คาด', en: 'As expected' } },
        { key: 'worse', label: { th: 'ต่ำกว่าที่คาด', en: 'Worse' } },
      ],
      required: true,
    },
    {
      key: 'comment',
      kind: 'text',
      label: { th: 'อยากบอกอะไรเพิ่มเติม', en: 'Anything else?' },
      maxLength: 500,
      required: false,
    },
  ],
  opened: 120,
  completed: 54,
  responseRatePct: '45.00',
  publishedAt: '2026-11-04T09:00:00+07:00',
  retiredAt: null,
  createdAt: '2026-11-03T09:00:00+07:00',
};

export class SurveyTemplateQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['draft', 'published', 'retired'], enumName: 'TemplateVersionStatus' })
  @IsOptional()
  @IsIn(['draft', 'published', 'retired'])
  status?: 'draft' | 'published' | 'retired';

  @ApiPropertyOptional({ enum: SURVEY_TRIGGERS, enumName: 'SurveyTrigger' })
  @IsOptional()
  @IsIn(SURVEY_TRIGGERS)
  trigger?: (typeof SURVEY_TRIGGERS)[number];
}

export class SurveyCountDto {
  @ApiProperty({ example: 'as_expected' })
  key!: string;

  @ApiProperty({ example: 'ตรงตามที่คาด' })
  label!: string;

  @ApiProperty({ type: 'integer', example: 31 })
  count!: number;
}

export class SurveyTextAnswerDto {
  @ApiProperty({ example: 'อยากได้กล่องที่แข็งขึ้นอีกนิด' })
  text!: string;

  @ApiProperty({ example: 'คุณส•••', description: 'Masked (PDPA)' })
  customer!: string;

  @ApiProperty({ type: String, nullable: true, example: 'OR-2610-0042' })
  orderCode!: string | null;
}

export class SurveyQuestionResultDto {
  @ApiProperty({ example: 'quality' })
  key!: string;

  @ApiProperty({ enum: QUESTION_KINDS, enumName: 'SurveyQuestionKind', example: 'single' })
  kind!: string;

  @ApiProperty({ example: 'คุณภาพงานพิมพ์ตรงกับที่คาดไหม' })
  label!: string;

  @ApiProperty({ type: 'integer', example: 54 })
  answered!: number;

  @ApiProperty({ type: [SurveyCountDto], description: 'Per option, or per score for a rating' })
  counts!: SurveyCountDto[];

  @ApiProperty({ type: String, nullable: true, example: null, description: 'Ratings, from 10 responses' })
  average!: string | null;

  @ApiProperty({ type: [SurveyTextAnswerDto], description: 'Free text, from 10 responses' })
  texts!: SurveyTextAnswerDto[];
}

export class SurveyResultsDto {
  @ApiProperty({ format: 'uuid', example: '0192f3a0-7c1e-7d2a-9b1f-0000000d1001' })
  templateId!: string;

  @ApiProperty({ type: 'integer', example: 120 })
  opened!: number;

  @ApiProperty({ type: 'integer', example: 54 })
  responses!: number;

  @ApiProperty({ type: String, nullable: true, example: '45.00' })
  completionRatePct!: string | null;

  @ApiProperty({ example: false, description: 'Fewer than 10 responses: counts only' })
  countsOnly!: boolean;

  @ApiProperty({ type: [SurveyQuestionResultDto] })
  questions!: SurveyQuestionResultDto[];
}

export const SURVEY_RESULTS_EXAMPLE: SurveyResultsDto = {
  templateId: '0192f3a0-7c1e-7d2a-9b1f-0000000d1001',
  opened: 120,
  responses: 54,
  completionRatePct: '45.00',
  countsOnly: false,
  questions: [
    {
      key: 'overall',
      kind: 'rating',
      label: 'ความพึงพอใจโดยรวม',
      answered: 54,
      counts: [
        { key: '1', label: '1', count: 0 },
        { key: '2', label: '2', count: 1 },
        { key: '3', label: '3', count: 5 },
        { key: '4', label: '4', count: 18 },
        { key: '5', label: '5', count: 30 },
      ],
      average: '4.43',
      texts: [],
    },
    {
      key: 'comment',
      kind: 'text',
      label: 'อยากบอกอะไรเพิ่มเติม',
      answered: 12,
      counts: [],
      average: null,
      texts: [{ text: 'อยากได้กล่องที่แข็งขึ้นอีกนิด', customer: 'คุณส•••', orderCode: 'OR-2610-0042' }],
    },
  ],
};

export const SUBMIT_EXAMPLE = {
  answers: { overall: 5, quality: 'as_expected', improve: ['lead_time'], comment: '' },
};
