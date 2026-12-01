import { PersonaProvider } from "@/components/shared/PersonaProvider";
import { Topbar } from "@/components/shared/Topbar";

export default function AppShellLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <PersonaProvider>
      <div
        className="min-h-screen p-2 sm:p-4"
        style={{ backgroundColor: "var(--color-page)" }}
      >
        <div
          className="min-h-[calc(100vh-1rem)] sm:min-h-[calc(100vh-2rem)] rounded-[24px] sm:rounded-[var(--radius-shell)] p-3 sm:p-5"
          style={{ backgroundColor: "var(--color-bg)" }}
        >
          <Topbar />
          <main className="mt-4">{children}</main>
        </div>
      </div>
    </PersonaProvider>
  );
}
