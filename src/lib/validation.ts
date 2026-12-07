import { z } from "zod";
import {
  accounts,
  categories,
  isSupportedCategoryPair,
  LEGACY_CATEGORY_MAP,
} from "./categories";

export const draftSchema = z
  .object({
    type: z.enum(["expense", "income"]),
    amount: z
      .string()
      .regex(/^\d{1,10}(\.\d{1,2})?$/)
      .refine((v) => Number(v) > 0 && Number(v) <= 9999999999.99),
    category: z.string().refine((value) =>
      categories.some((category) => category.name === value) ||
      Object.hasOwn(LEGACY_CATEGORY_MAP, value),
    ),
    subcategory: z.string().max(60).default(""),
    merchant: z.string().trim().max(60).default(""),
    detail: z.string().trim().max(60).default(""),
    title: z.string().trim().min(1).max(120),
    date: z.iso.date(),
    source: z.enum(["manual", "text", "voice", "photo"]),
    account: z.string().refine((v) => accounts.includes(v)),
    id: z.uuid().optional(),
    createdAt: z.iso.datetime({ offset: true }).optional(),
    updatedAt: z.iso.datetime({ offset: true }).optional(),
  })
  .superRefine((value, ctx) => {
    if (!isSupportedCategoryPair(value.category, value.subcategory)) {
      ctx.addIssue({
        code: "custom",
        path: [categories.some((category) => category.name === value.category) ? "subcategory" : "category"],
        message: "细分类与一级分类不匹配",
      });
    }
  });
