import { z } from "zod";
import { diffDays, isValidISODate } from "./dates";
import { normalizeTags } from "./tags";
import { SLOTS, dailyTotal } from "./simulate";
import { MISSED_DOSE_KEPT, PACK_UNITS, RESERVE_USE_REASONS } from "./types";

const isHalfStep = (n: number) => Number.isInteger(n * 2);

export const dateSchema = z
  .string()
  .refine(isValidISODate, "日期无效")
  .refine((d) => d >= "2000-01-01" && d <= "2100-12-31", "日期超出范围");

export const quantitySchema = z
  .number({ error: "请输入数量" })
  .finite()
  .positive("数量必须大于 0")
  .max(100_000, "数量过大")
  .refine(isHalfStep, "数量只能是整数或 0.5 的倍数");

export const reserveSchema = z
  .number({ error: "请输入数量" })
  .finite()
  .min(0, "数量不能为负")
  .max(100_000, "数量过大")
  .refine(isHalfStep, "数量只能是整数或 0.5 的倍数");

export const doseSchema = z
  .number({ error: "请输入颗数" })
  .finite()
  .min(0, "颗数不能为负")
  .max(100, "单次颗数过大")
  .refine(isHalfStep, "颗数只能是整数或 0.5 的倍数");

const text = (label: string, max = 100) => z.string().trim().max(max, `${label}最多 ${max} 个字`);

export const perBoxSchema = z
  .number({ error: "请输入每盒/瓶颗数" })
  .finite()
  .positive("每盒/瓶颗数必须大于 0")
  .max(10_000, "每盒/瓶颗数过大")
  .refine(isHalfStep, "每盒/瓶颗数只能是整数或 0.5 的倍数")
  .nullable();

export const tagsSchema = z
  .array(z.string().max(40, "标签太长"))
  .max(30, "标签太多")
  .transform((tags) => normalizeTags(tags));

/** One manufacturer's / brand's pack of a medication. */
export const packSchema = z.object({
  brand: text("厂家/品牌").transform((v) => v || null),
  packUnit: z.enum(PACK_UNITS).default("盒"),
  perBox: perBoxSchema.default(null),
});

/** A medication with its default pack (brand / packUnit / perBox). */
export const medicationSchema = packSchema.extend({
  name: text("药品名称").min(1, "请填写药品名称"),
  dosage: text("含量/规格").min(1, "请填写含量/规格"),
  tags: tagsSchema.default([]),
});

/** What the edit form changes: the packs are edited one by one. */
/** Tags taken from the drug catalog, for several medications at once. */
export const catalogTagsSchema = z.array(z.object({ id: z.number().int().positive(), tags: tagsSchema })).max(500, "药品太多");

export const medicationInfoSchema = z.object({
  name: text("药品名称").min(1, "请填写药品名称"),
  dosage: text("含量/规格").min(1, "请填写含量/规格"),
  tags: tagsSchema.default([]),
});

export const supplySchema = z.object({
  date: dateSchema,
  quantity: quantitySchema,
  /** Which pack was bought; null = not recorded. */
  packId: z.number().int().positive().nullable().default(null),
});

export const regimenSchema = z.object({
  effectiveFrom: dateSchema,
  morning: doseSchema,
  noon: doseSchema,
  evening: doseSchema,
});

export const createMedicationSchema = medicationSchema.extend({
  reserve: reserveSchema.default(0),
  initialSupply: supplySchema.omit({ packId: true }).nullable(),
  initialRegimen: regimenSchema.nullable(),
});

export const staySchema = z
  .object({ startDate: dateSchema, endDate: dateSchema })
  .refine((s) => s.endDate >= s.startDate, "出院日期不能早于入院日期");

/** Pills going into a reserve on a day. */
export const reserveEntrySchema = z.object({ date: dateSchema, quantity: quantitySchema });

/** Where pills taken out of a reserve came from (药品来源): printed with them on the PDF lists. */
const sourceSchema = text("药品来源", 200).min(1, "请填写药品来源");

/** Pills taken out of a reserve on a day. */
export const reserveDrawSchema = reserveEntrySchema.extend({ source: sourceSchema });

const noteSchema = text("备注", 200)
  .nullish()
  .transform((v) => v || null);

/**
 * Pills that left a reserve straight on a day: why, and anything written down (其他 needs it). For
 * 已服用 also the dose they were taken at (早 / 中 / 晚) and whether it was the regimen's dose
 * (`regular`); both are dropped for any other reason.
 */
export const reserveUseSchema = reserveEntrySchema
  .extend({
    reason: z.enum(RESERVE_USE_REASONS, { error: "请选择消耗原因" }),
    timeOfDay: z.enum(SLOTS).nullish(),
    regular: z.boolean().nullish(),
    note: noteSchema,
  })
  .refine((u) => u.reason !== "taken" || u.timeOfDay, { message: "请选择哪一顿吃的", path: ["timeOfDay"] })
  .refine((u) => u.reason !== "other" || u.note, { message: "选了“其他”，请在备注里写明原因", path: ["note"] })
  .transform((u) => {
    const taken = u.reason === "taken";
    return { ...u, timeOfDay: taken ? (u.timeOfDay ?? null) : null, regular: taken && !!u.regular };
  });

/** 漏服: (part of) a dose not taken, and where its pills went (`packId`: whose reserve, when there). */
export const missedDoseSchema = z.object({
  date: dateSchema,
  slot: z.enum(SLOTS, { error: "请选择哪一顿没吃" }),
  quantity: quantitySchema,
  kept: z.enum(MISSED_DOSE_KEPT, { error: "请选择没吃的药放到哪里" }),
  packId: z.number().int().positive().nullish().transform((v) => v ?? null),
});

/** How many pills to take out of each pack's reserve when a medication starts being taken. */
export const reserveDrawsSchema = z
  .array(z.object({ packId: z.number().int().positive(), quantity: quantitySchema, source: sourceSchema }))
  .max(50, "厂家太多");

export const idSchema = z.number().int().positive();

const slotsDoneSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)], { error: "清点时间无效" });
const dosesSchema = z.object({ morning: doseSchema, noon: doseSchema, evening: doseSchema });
const countedSchema = reserveSchema.nullable();

/**
 * One-click import. `stock` / `reserve` null = leave unchanged; `regimen` null = keep the
 * current one. Stock is counted at `at`: after `slotsDone` of that day's doses. An existing
 * medication's row is about one of its packs (manufacturers): stock and reserve are that pack's.
 */
export const importSchema = z
  .object({
    at: z.object({ date: dateSchema, slotsDone: slotsDoneSchema }),
    rows: z
      .array(
        z.discriminatedUnion("kind", [
          z.object({
            kind: z.literal("existing"),
            id: idSchema,
            /** The pack the line is about (its unit / pills per pack are set), or a new one by brand. */
            pack: z.union([z.object({ id: idSchema }), z.object({ brand: text("厂家/品牌").min(1, "请填写厂家/品牌") })]).nullable().default(null),
            packUnit: z.enum(PACK_UNITS),
            perBox: perBoxSchema,
            stock: countedSchema,
            reserve: countedSchema,
            regimen: dosesSchema.nullable(),
          }),
          medicationSchema.extend({
            kind: z.literal("new"),
            stock: countedSchema,
            reserve: countedSchema,
            regimen: dosesSchema.nullable(),
          }),
        ]),
      )
      .min(1, "没有要录入的内容")
      .max(300, "一次最多录入 300 种药"),
  })
  .refine((v) => {
    const keys = v.rows.flatMap((r) =>
      r.kind === "existing" ? [`${r.id}|${!r.pack ? "" : "id" in r.pack ? r.pack.id : r.pack.brand.replace(/\s+/g, "").toLowerCase()}`] : [],
    );
    return new Set(keys).size === keys.length;
  }, "同一种药的同一个厂家出现了两次");

/** The most days one pill box can hold. */
export const PILL_BOX_MAX_DAYS = 62;

/**
 * 配药: a pill box filled on `preparedOn` with the doses of `startDate`–`endDate`; each item is a
 * medication's doses from its `fromDate` on. `leftOut`: medications kept out of the box on purpose.
 */
export const pillBoxSchema = z
  .object({
    preparedOn: dateSchema,
    startDate: dateSchema,
    endDate: dateSchema,
    items: z
      .array(z.object({ medicationId: idSchema, fromDate: dateSchema, morning: doseSchema, noon: doseSchema, evening: doseSchema }))
      .max(2000, "药盒里的药太多"),
    leftOut: z.array(idSchema).max(500, "药品太多").default([]),
  })
  .refine((v) => v.startDate >= v.preparedOn, { message: "分药日期不能晚于药盒第一天", path: ["startDate"] })
  .refine((v) => v.endDate >= v.startDate, { message: "最后一天不能早于第一天", path: ["endDate"] })
  .refine((v) => diffDays(v.endDate, v.startDate) < PILL_BOX_MAX_DAYS, { message: `一次最多配 ${PILL_BOX_MAX_DAYS} 天`, path: ["endDate"] })
  .refine((v) => v.items.every((i) => i.fromDate >= v.startDate && i.fromDate <= v.endDate), "每种药的日期要在药盒的日期之内")
  .refine((v) => new Set(v.items.map((i) => `${i.medicationId}|${i.fromDate}`)).size === v.items.length, "同一种药同一天出现了两次")
  .refine((v) => v.items.some((i) => dailyTotal(i) > 0), "药盒里至少要放一种药")
  .refine((v) => !v.items.some((i) => v.leftOut.includes(i.medicationId)), "一种药不能既放进药盒又不放");

/** Pills of a medication taken out of its reserve into the stock because the pill box holds them. */
export const boxDrawsSchema = z.array(z.object({ medicationId: idSchema, quantity: quantitySchema })).max(500, "药品太多");

export type MedicationFields = z.input<typeof medicationSchema>;
export type MedicationInfoFields = z.input<typeof medicationInfoSchema>;
export type CatalogTagsFields = z.input<typeof catalogTagsSchema>;
export type PackFields = z.input<typeof packSchema>;
export type SupplyFields = z.input<typeof supplySchema>;
export type RegimenFields = z.infer<typeof regimenSchema>;
export type StayFields = z.infer<typeof staySchema>;
export type ReserveEntryFields = z.infer<typeof reserveEntrySchema>;
export type ReserveDrawFields = z.infer<typeof reserveDrawSchema>;
export type ReserveUseFields = z.input<typeof reserveUseSchema>;
export type MissedDoseFields = z.input<typeof missedDoseSchema>;
export type ReserveDrawsFields = z.infer<typeof reserveDrawsSchema>;
export type CreateMedicationFields = z.input<typeof createMedicationSchema>;
export type ImportFields = z.input<typeof importSchema>;
export type PillBoxFields = z.input<typeof pillBoxSchema>;
export type BoxDrawsFields = z.input<typeof boxDrawsSchema>;
