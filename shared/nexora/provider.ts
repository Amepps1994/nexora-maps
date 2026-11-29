import { z } from "zod";
import { ROUTE_LIMITS } from "./route-limits";
export const coordinateSchema = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);
const stepSchema = z.object({
  distance: z.number().min(0),
  duration: z.number().min(0),
  name: z.string().optional(),
  ref: z.string().optional(),
  maneuver: z.object({
    location: coordinateSchema,
    type: z.string(),
    modifier: z.string().optional(),
    exit: z.number().int().positive().optional(),
  }),
});
export const osrmSchema = z.object({
  code: z.literal("Ok"),
  routes: z
    .array(
      z.object({
        distance: z.number().min(0),
        duration: z.number().min(0),
        // V6-CAR-01: declared complexity limits (shared/nexora/route-limits.ts).
        geometry: z.object({
          coordinates: z
            .array(coordinateSchema)
            .min(2)
            .max(ROUTE_LIMITS.maxVertices),
        }),
        legs: z
          .array(
            z.object({
              distance: z.number().min(0).optional(),
              duration: z.number().min(0).optional(),
              steps: z.array(stepSchema).min(1).max(ROUTE_LIMITS.maxSteps),
            }),
          )
          .min(1)
          .max(ROUTE_LIMITS.maxLegs)
          .refine(
            (legs) => {
              let n = 0;
              for (const leg of legs) n += leg.steps.length;
              return n <= ROUTE_LIMITS.maxSteps;
            },
            { message: "too many steps" },
          ),
      }),
    )
    .min(1)
    .max(8),
});
/** Coerce a provider number (LocationIQ/Nominatim send strings) but reject blank
 * or null values, which `z.coerce.number()` would otherwise turn into 0 — a
 * result at 0°, 0° in the Gulf of Guinea (GEO-005). */
const providerNumber = (min: number, max: number) =>
  z.preprocess(
    (v) =>
      v === null || v === undefined || (typeof v === "string" && v.trim() === "")
        ? Number.NaN
        : v,
    z.coerce.number().min(min).max(max),
  );
export const geocoderSchema = z
  .array(
    z.object({
      place_id: z.union([z.string(), z.number()]),
      name: z.string().optional(),
      display_name: z.string().min(1),
      lon: providerNumber(-180, 180),
      lat: providerNumber(-90, 90),
      type: z.string().optional(),
    }),
  )
  .max(20);
