import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { requestDemo } from "@/app/actions/request-demo";
import { getDb } from "@/lib/db";

vi.mock("./notify", () => ({ notifyNewLead: vi.fn() }));

it.skipIf(!process.env.DATABASE_URL)("RIKDP-117: persiste el lead válido y rechaza el inválido", async () => {
  const db = getDb();
  const email = `${randomUUID()}@pt3.test`;
  const form = new FormData();
  form.set("name", "Inspectora de prueba");
  form.set("email", email);
  form.set("company", "Planta PT3");
  form.set("startedAt", String(Date.now() - 10_000));
  try {
    expect(await requestDemo({ status: "idle" }, form)).toMatchObject({ status: "invalid", errors: { consent: expect.any(String) } });
    expect(await db.lead.count({ where: { email } })).toBe(0);
    form.set("consent", "on");
    expect(await requestDemo({ status: "idle" }, form)).toEqual({ status: "sent" });
    expect(await db.lead.findFirst({ where: { email } })).toMatchObject({ companyName: "Planta PT3", consentedAt: expect.any(Date) });
  } finally {
    await db.lead.deleteMany({ where: { email } });
  }
});
