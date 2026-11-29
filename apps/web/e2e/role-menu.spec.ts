import { expect, isolatedClientHeaders, test } from "./fixtures";
import { SignInPage } from "./pages/sign-in-page";
import { createAccount, createSuperadmin, deleteAccount, hasDatabase } from "./support/accounts";
import { totpCode } from "./support/totp";

// Tabla de aceptación independiente de la implementación de permisos del panel.
const cases = [
  {
    role: "SUPERADMIN",
    links: ["Inicio", "Salud del sistema", "Empresas", "Auditoría", "Seguridad"],
    allowed: { label: "Empresas", path: "/panel/admin/empresas" },
    denied: "/panel/inspeccion",
  },
  {
    role: "ADMIN",
    links: ["Inicio", "Inspeccionar", "Dashboard", "Historial", "Reportes", "Catálogos", "Usuarios", "Estaciones", "Auditoría", "Seguridad"],
    allowed: { label: "Usuarios", path: "/panel/admin/usuarios" },
    denied: "/panel/admin/empresas",
  },
  {
    role: "INSPECTOR",
    links: ["Inicio", "Inspeccionar", "Dashboard", "Historial", "Catálogos", "Seguridad"],
    allowed: { label: "Historial", path: "/panel/inspecciones" },
    denied: "/panel/reportes",
  },
  {
    role: "VIEWER",
    links: ["Inicio", "Dashboard", "Historial", "Reportes", "Catálogos", "Seguridad"],
    allowed: { label: "Reportes", path: "/panel/reportes" },
    denied: "/panel/inspeccion",
  },
] as const;

test.describe("RIKDP-183 · Menú del panel por rol", { tag: "@regression" }, () => {
  test.skip(!hasDatabase(), "Necesita DATABASE_URL para las cuentas aisladas.");

  for (const { role, links, allowed, denied } of cases) {
    test(`${role} ve su menú y puede usar únicamente las rutas permitidas del caso`, async ({ browser, context, page, baseURL }) => {
      const account = role === "SUPERADMIN" ? await createSuperadmin() : await createAccount(role);
      try {
        const authContext = await browser.newContext({ baseURL, extraHTTPHeaders: isolatedClientHeaders() });
        try {
          // Cada rol tiene una sesión independiente. El estado queda en memoria.
          const authPage = await authContext.newPage();
          const signIn = new SignInPage(authPage);
          await signIn.goto("/panel");
          await signIn.signIn(account.email, account.password);
          if ("totpSecret" in account && typeof account.totpSecret === "string") {
            await signIn.completeTwoFactor(await totpCode(account.totpSecret));
          }
          await expect(authPage).toHaveURL(/\/panel$/);
          const state = await authContext.storageState();
          await context.addCookies(state.cookies);
        } finally {
          await authContext.close();
        }

        await page.goto("/panel");
        const menu = page.getByRole("navigation", { name: "Panel" });
        await expect(menu.getByRole("link")).toHaveText([...links]);
        await menu.getByRole("link", { name: allowed.label, exact: true }).click();
        await expect(page).toHaveURL(new URL(allowed.path, baseURL).href);
        expect((await page.goto(denied))?.status()).toBe(403);
        await expect(page.getByRole("heading", { name: "Esta sección no está disponible para tu rol" })).toBeVisible();
      } finally {
        await deleteAccount(account);
      }
    });
  }
});
