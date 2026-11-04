import { CurrentActor } from '@common/auth/auth.decorators';
import { Can } from '@common/auth/can.decorator';
import { type Actor, type UserActor } from '@common/context/actor';
import { DomainException } from '@common/errors/domain.exception';
import { IfMatch } from '@common/etag/etag.interceptor';
import { resolveLanguage } from '@common/i18n/language';
import {
  ApiConcurrency,
  ApiEndpoint,
  ApiEtag,
  ApiStandardErrors,
  ApiSuccess,
} from '@common/openapi/decorators';
import { ApiPaginated } from '@common/pagination/api-paginated.decorator';
import { toBangkokIso } from '@common/time/bangkok';
import { ApiSurface } from '@modules/surfaces/surfaces';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiParam } from '@nestjs/swagger';
import { type Response } from 'express';

import { TEMPLATE_ACTIONS, type TemplateAction } from './surveys';
import {
  CreateSurveyTemplateDto,
  SUBMIT_EXAMPLE,
  SubmitSurveyDto,
  SURVEY_EXAMPLE,
  SURVEY_RESULTS_EXAMPLE,
  SURVEY_TEMPLATE_EXAMPLE,
  SurveyEnvelopeDto,
  SurveyInstanceDto,
  SurveyResultsDto,
  SurveySubmittedDto,
  SurveyTemplateDto,
  SurveyTemplateQuery,
  UpdateSurveyTemplateDto,
} from './surveys.dto';
import {
  instanceText,
  type InstanceView,
  SurveysService,
  templateEtag,
  type TemplateView,
} from './surveys.service';

const DECISIONS = ['D-491', 'D-482', 'D-490'];
const surveyParam = ApiParam({ name: 'surveyId', format: 'uuid' });
const templateParam = ApiParam({ name: 'templateId', format: 'uuid' });

function customer(actor: Actor): UserActor {
  if (actor.type !== 'user' || actor.audience !== 'customer') throw new DomainException('auth.forbidden');
  return actor;
}

function staff(actor: Actor): UserActor {
  if (actor.type !== 'user' || actor.audience !== 'staff') throw new DomainException('auth.forbidden');
  return actor;
}

function instanceDto(v: InstanceView, lang: 'th' | 'en'): SurveyInstanceDto {
  const i = v.instance;
  return {
    id: i.publicId,
    trigger: i.template.trigger,
    orderCode: i.template.trigger === 'post_delivery' ? (i.order?.orderCode ?? null) : null,
    status: i.status,
    expiresAt: toBangkokIso(i.expiresAt),
    rewardPoints: v.rewardPoints,
    ...instanceText(i, lang),
  };
}

function templateDto(v: TemplateView): SurveyTemplateDto {
  const r = v.row;
  return {
    id: r.publicId,
    code: r.code,
    version: r.version,
    trigger: r.trigger,
    status: r.status,
    rewardEnabled: r.rewardEnabled,
    title: r.title as unknown as SurveyTemplateDto['title'],
    questions: r.questions as unknown as SurveyTemplateDto['questions'],
    opened: v.opened,
    completed: v.completed,
    responseRatePct: v.opened ? ((v.completed / v.opened) * 100).toFixed(2) : null,
    publishedAt: r.publishedAt ? toBangkokIso(r.publishedAt) : null,
    retiredAt: r.retiredAt ? toBangkokIso(r.retiredAt) : null,
    createdAt: toBangkokIso(r.createdAt),
  };
}

/** `/v1/store/surveys` — my in-app surveys (D-491). */
@ApiSurface('store', 'surveys')
@Controller('surveys')
export class StoreSurveysController {
  constructor(private readonly surveys: SurveysService) {}

  @Get('next')
  @ApiEndpoint({
    id: 'store.surveys.next',
    summary: 'Get the survey to show now',
    description:
      'The one `open` survey to show now (oldest first), or `{ "survey": null }`. Read-only: mark it `seen` once it ' +
      'was shown (D-491 "shown once"). Text in the `Accept-Language` language.',
    implements: DECISIONS,
  })
  @ApiSuccess(200, {
    description: 'Survey or null',
    type: SurveyEnvelopeDto,
    example: { survey: SURVEY_EXAMPLE },
  })
  @ApiStandardErrors('validation.failed')
  async next(
    @CurrentActor() actor: Actor,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<SurveyEnvelopeDto> {
    const v = await this.surveys.next(customer(actor).userId);
    return { survey: v ? instanceDto(v, resolveLanguage(acceptLanguage)) : null };
  }

  @Get(':surveyId')
  @surveyParam
  @ApiEndpoint({
    id: 'store.surveys.get',
    summary: 'Get one of my surveys',
    description: 'Any of my surveys that has not expired (the deep link of the notification), in any status.',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Survey', type: SurveyEnvelopeDto, example: { survey: SURVEY_EXAMPLE } })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async get(
    @CurrentActor() actor: Actor,
    @Param('surveyId', ParseUUIDPipe) surveyId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<SurveyEnvelopeDto> {
    const v = await this.surveys.mine(customer(actor).userId, surveyId);
    return { survey: instanceDto(v, resolveLanguage(acceptLanguage)) };
  }

  @Post(':surveyId/actions/seen')
  @HttpCode(200)
  @surveyParam
  @ApiEndpoint({
    id: 'store.surveys.markSeen',
    summary: 'Mark a survey as shown',
    description:
      '`open` → `seen`: `next` no longer returns it; it stays answerable by link until it expires. Idempotent.',
    implements: DECISIONS,
  })
  @ApiSuccess(200, {
    description: 'Survey',
    type: SurveyEnvelopeDto,
    example: { survey: { ...SURVEY_EXAMPLE, status: 'seen' } },
  })
  @ApiStandardErrors('http.not_found', 'validation.failed', 'surveys.not_open')
  async markSeen(
    @CurrentActor() actor: Actor,
    @Param('surveyId', ParseUUIDPipe) surveyId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<SurveyEnvelopeDto> {
    const v = await this.surveys.markSeen(customer(actor), surveyId);
    return { survey: instanceDto(v, resolveLanguage(acceptLanguage)) };
  }

  @Post(':surveyId/actions/dismiss')
  @HttpCode(200)
  @surveyParam
  @ApiEndpoint({
    id: 'store.surveys.dismiss',
    summary: 'Dismiss a survey',
    description: 'Final: the survey leaves the feed and can no longer be answered.',
    implements: DECISIONS,
  })
  @ApiSuccess(200, {
    description: 'Survey',
    type: SurveyEnvelopeDto,
    example: { survey: { ...SURVEY_EXAMPLE, status: 'dismissed', rewardPoints: 0 } },
  })
  @ApiStandardErrors('http.not_found', 'validation.failed', 'surveys.not_open')
  async dismiss(
    @CurrentActor() actor: Actor,
    @Param('surveyId', ParseUUIDPipe) surveyId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<SurveyEnvelopeDto> {
    const v = await this.surveys.dismiss(customer(actor), surveyId);
    return { survey: instanceDto(v, resolveLanguage(acceptLanguage)) };
  }

  @Post(':surveyId/responses')
  @surveyParam
  @ApiEndpoint({
    id: 'store.surveys.submit',
    summary: 'Answer a survey',
    description:
      'Answers by question key → `completed`; earns the survey reward once per survey (D-490: THB 20 = 8 points, ' +
      'under the D-476 cap). A completed, dismissed or expired survey answers `surveys.not_open`.',
    implements: DECISIONS,
  })
  @ApiBody({ type: SubmitSurveyDto, examples: { default: { value: SUBMIT_EXAMPLE } } })
  @ApiSuccess(201, {
    description: 'Completed',
    type: SurveySubmittedDto,
    example: { status: 'completed', rewardPoints: 8 },
  })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'surveys.not_open',
  )
  submit(
    @CurrentActor() actor: Actor,
    @Param('surveyId', ParseUUIDPipe) surveyId: string,
    @Body() body: SubmitSurveyDto,
  ): Promise<SurveySubmittedDto> {
    return this.surveys.submit(customer(actor), surveyId, body.answers);
  }
}

/** `/v1/admin/surveys/templates` — Marketing's survey templates and results (D-491). */
@ApiSurface('admin', 'surveys')
@Controller('surveys/templates')
export class AdminSurveysController {
  constructor(private readonly surveys: SurveysService) {}

  @Get()
  @Can('promotions.read')
  @ApiEndpoint({
    id: 'admin.surveys.listTemplates',
    summary: 'List survey templates',
    description: 'Every version, with the instances opened and completed (response rate).',
    implements: DECISIONS,
  })
  @ApiPaginated(SurveyTemplateDto, { example: SURVEY_TEMPLATE_EXAMPLE })
  @ApiStandardErrors('validation.failed')
  async list(@Query() q: SurveyTemplateQuery) {
    const { rows, total } = await this.surveys.listTemplates(q);
    return { data: rows.map(templateDto), meta: { page: q.page, perPage: q.perPage, total } };
  }

  @Post()
  @Can('promotions.manage')
  @ApiEndpoint({
    id: 'admin.surveys.createTemplate',
    summary: 'Create a survey template',
    description:
      'A draft, version 1: 3–5 questions (rating, single, multi, text), unique keys, 2–6 options, text ≤ 500 ' +
      'characters (D-491). Publish it with `publish`.',
    implements: DECISIONS,
  })
  @ApiEtag()
  @ApiBody({
    type: CreateSurveyTemplateDto,
    examples: {
      default: {
        value: {
          code: 'post_delivery_v1',
          trigger: 'post_delivery',
          rewardEnabled: true,
          title: SURVEY_TEMPLATE_EXAMPLE.title,
          questions: SURVEY_TEMPLATE_EXAMPLE.questions,
        },
      },
    },
  })
  @ApiSuccess(201, {
    description: 'Template',
    type: SurveyTemplateDto,
    example: {
      ...SURVEY_TEMPLATE_EXAMPLE,
      status: 'draft',
      publishedAt: null,
      opened: 0,
      completed: 0,
      responseRatePct: null,
    },
  })
  @ApiStandardErrors('http.bad_request', 'http.malformed_json', 'validation.failed')
  async create(
    @CurrentActor() actor: Actor,
    @Body() body: CreateSurveyTemplateDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SurveyTemplateDto> {
    const v = await this.surveys.createTemplate(staff(actor), body);
    res.setHeader('ETag', templateEtag(v.row));
    return templateDto(v);
  }

  @Get(':templateId')
  @Can('promotions.read')
  @templateParam
  @ApiEndpoint({
    id: 'admin.surveys.getTemplate',
    summary: 'Get a survey template',
    description: 'One version with its questions and its instances opened and completed (D-491).',
    implements: DECISIONS,
  })
  @ApiEtag()
  @ApiSuccess(200, { description: 'Template', type: SurveyTemplateDto, example: SURVEY_TEMPLATE_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  async get(
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SurveyTemplateDto> {
    const v = await this.surveys.getTemplate(templateId);
    res.setHeader('ETag', templateEtag(v.row));
    return templateDto(v);
  }

  @Patch(':templateId')
  @Can('promotions.manage')
  @templateParam
  @ApiEndpoint({
    id: 'admin.surveys.updateTemplate',
    summary: 'Edit a draft survey template',
    description:
      'Drafts only (`surveys.template_published` otherwise: add a new version). Guarded by `If-Match`.',
    implements: DECISIONS,
  })
  @ApiConcurrency()
  @ApiEtag()
  @ApiBody({ type: UpdateSurveyTemplateDto, examples: { default: { value: { rewardEnabled: false } } } })
  @ApiSuccess(200, { description: 'Template', type: SurveyTemplateDto, example: SURVEY_TEMPLATE_EXAMPLE })
  @ApiStandardErrors(
    'http.bad_request',
    'http.malformed_json',
    'http.not_found',
    'validation.failed',
    'surveys.template_published',
  )
  async update(
    @CurrentActor() actor: Actor,
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @IfMatch() ifMatch: string | undefined,
    @Body() body: UpdateSurveyTemplateDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SurveyTemplateDto> {
    const v = await this.surveys.updateTemplate(staff(actor), templateId, ifMatch, body);
    res.setHeader('ETag', templateEtag(v.row));
    return templateDto(v);
  }

  @Post(':templateId/actions/:action')
  @HttpCode(200)
  @Can('promotions.manage')
  @templateParam
  @ApiParam({ name: 'action', enum: TEMPLATE_ACTIONS, enumName: 'SurveyTemplateAction' })
  @ApiEndpoint({
    id: 'admin.surveys.templateAction',
    summary: 'Publish, retire or version a survey template',
    description:
      '`publish` a draft (one published per trigger: `surveys.trigger_taken`), `retire` a published one (open surveys ' +
      'stay answerable), or `new-version` (a draft copy with the next version number).',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Template', type: SurveyTemplateDto, example: SURVEY_TEMPLATE_EXAMPLE })
  @ApiStandardErrors(
    'http.not_found',
    'validation.failed',
    'surveys.template_published',
    'surveys.trigger_taken',
  )
  async action(
    @CurrentActor() actor: Actor,
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @Param('action') action: string,
  ): Promise<SurveyTemplateDto> {
    if (!(TEMPLATE_ACTIONS as readonly string[]).includes(action))
      throw new DomainException('http.not_found');
    return templateDto(await this.surveys.templateAction(staff(actor), templateId, action as TemplateAction));
  }

  @Get(':templateId/results')
  @Can('promotions.read')
  @templateParam
  @ApiEndpoint({
    id: 'admin.surveys.results',
    summary: 'Survey results',
    description:
      'Per question: counts per option (per score for ratings), the rating average and free text with the customer ' +
      'masked and the order code; fewer than 10 responses → counts only (D-491). Internal to Marketing and Finance.',
    implements: DECISIONS,
  })
  @ApiSuccess(200, { description: 'Results', type: SurveyResultsDto, example: SURVEY_RESULTS_EXAMPLE })
  @ApiStandardErrors('http.not_found', 'validation.failed')
  results(
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @Headers('accept-language') acceptLanguage: string | undefined,
  ): Promise<SurveyResultsDto> {
    return this.surveys.results(templateId, resolveLanguage(acceptLanguage));
  }
}
