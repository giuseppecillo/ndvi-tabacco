import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListManagedUsageQueryKey,
  getListManagedUsersQueryKey,
  getListPreregistrationsQueryKey,
  useActivatePreregistration,
  useListPreregistrations,
  useRejectPreregistration,
  type ActivatePreregistrationInputPlan,
  type UserPreregistration,
} from "@workspace/api-client-react";
import { Btn, Card, ErrorNote, fmtDate, OkNote, Skeleton } from "./ui";
import { t, useLanguage } from "../i18n/runtime";

const inputClass =
  "w-full min-h-[42px] rounded-xl border border-[var(--nc-line)] bg-[#f4efe3] px-3 py-1.5 text-sm text-[var(--nc-ink)]";

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

const PLAN_SUMMARY: Record<"standard" | "pro", string> = {
  standard: "Standard — Fino a 50 rilievi e 50 mappe di prescrizione interpolate",
  pro: "Pro — Fino a 50 GB di dati di rilievi e mappe di prescrizione interpolate",
};

function PreregRow({
  item,
  writable,
  onDone,
}: {
  item: UserPreregistration;
  writable: boolean;
  onDone: (msg: string) => void;
}) {
  useLanguage();
  const qc = useQueryClient();
  const [plan, setPlan] = useState<ActivatePreregistrationInputPlan>(item.plan);
  const [startsOn, setStartsOn] = useState(todayIso());
  const [confirmReject, setConfirmReject] = useState(false);

  const invalidate = () => {
    for (const queryKey of [
      getListPreregistrationsQueryKey(),
      getListManagedUsersQueryKey(),
      getListManagedUsageQueryKey(),
    ]) {
      void qc.invalidateQueries({ queryKey });
    }
  };

  const activate = useActivatePreregistration({
    mutation: {
      onSuccess: data => {
        invalidate();
        onDone(data.message);
      },
    },
  });

  const reject = useRejectPreregistration({
    mutation: {
      onSuccess: data => {
        invalidate();
        onDone(data.message);
      },
    },
  });

  const canActivate = writable && /^\d{4}-\d{2}-\d{2}$/.test(startsOn) && !activate.isPending && !reject.isPending;

  return (
    <li className="py-4" data-testid={`row-prereg-${item.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-base font-semibold text-[var(--nc-leaf)]">
            {item.firstName} {item.lastName}
            <span className="nc-mono ml-2 rounded-full bg-[#e9f2e3] px-2.5 py-0.5 text-xs font-semibold text-[var(--nc-leaf)]">
              {item.plan === "pro" ? "PRO" : "STANDARD"}
            </span>
          </p>
          <p className="nc-mono break-all text-xs text-[var(--nc-muted)]">
            {item.email} · @{item.username} · {fmtDate(item.createdAt)}
          </p>
        </div>
        <span className="text-xs text-[var(--nc-muted)]">
          {item.adminNotifiedAt ? t("Notifica email inviata") : t("In attesa in piattaforma")}
        </span>
      </div>

      <dl className="mt-3 grid gap-x-6 gap-y-1.5 rounded-xl border border-[var(--nc-line)]/80 bg-[#f4efe3]/55 p-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <dt className="text-[var(--nc-muted)]">{t("Piano richiesto")}</dt>
          <dd className="font-medium text-[var(--nc-ink)]">{t(PLAN_SUMMARY[item.plan])}</dd>
        </div>
        <div>
          <dt className="text-[var(--nc-muted)]">{t("Telefono")}</dt>
          <dd className="font-medium text-[var(--nc-ink)]">{item.phone}</dd>
        </div>
        <div>
          <dt className="text-[var(--nc-muted)]">{t("Indirizzo")}</dt>
          <dd className="font-medium text-[var(--nc-ink)]">
            {item.address}, {item.city} ({item.province})
          </dd>
        </div>
        <div>
          <dt className="text-[var(--nc-muted)]">{t("Codice fiscale")}</dt>
          <dd className="nc-mono font-medium text-[var(--nc-ink)]">{item.taxCode}</dd>
        </div>
        <div>
          <dt className="text-[var(--nc-muted)]">{t("Partita IVA")}</dt>
          <dd className="nc-mono font-medium text-[var(--nc-ink)]">{item.vatNumber || "—"}</dd>
        </div>
      </dl>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="text-xs font-medium text-[var(--nc-ink)]">
          {t("Piano da attivare")}
          <select
            className={`${inputClass} mt-1`}
            value={plan}
            onChange={e => setPlan(e.target.value as ActivatePreregistrationInputPlan)}
            data-testid={`select-prereg-plan-${item.id}`}
          >
            <option value="standard">Standard (50 rilievi / 50 mappe)</option>
            <option value="pro">Pro (50 GB)</option>
          </select>
        </label>
        <label className="text-xs font-medium text-[var(--nc-ink)]">
          {t("Data di inizio")}
          <input
            type="date"
            className={`${inputClass} mt-1`}
            value={startsOn}
            onChange={e => setStartsOn(e.target.value)}
            required
            data-testid={`input-prereg-starts-${item.id}`}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Btn
            variant="primary"
            className="!px-4 !py-2"
            disabled={!canActivate}
            onClick={() => activate.mutate({ id: item.id, data: { plan, startsOn } })}
          >
            <span data-testid={`button-activate-prereg-${item.id}`}>
              {activate.isPending ? t("Attivazione…") : t("Attiva utente e piano")}
            </span>
          </Btn>
          {confirmReject ? (
            <>
              <Btn
                variant="danger"
                className="!px-3 !py-2"
                disabled={reject.isPending}
                onClick={() => reject.mutate({ id: item.id })}
              >
                {reject.isPending ? "…" : t("Conferma rifiuto")}
              </Btn>
              <Btn variant="ghost" className="!px-3 !py-2" onClick={() => setConfirmReject(false)}>
                {t("Annulla")}
              </Btn>
            </>
          ) : (
            <Btn
              variant="ghost"
              className="!px-3 !py-2"
              disabled={activate.isPending || reject.isPending}
              onClick={() => setConfirmReject(true)}
            >
              {t("Rifiuta")}
            </Btn>
          )}
        </div>
      </div>

      {activate.isError && (
        <div className="mt-2">
          <ErrorNote error={activate.error} />
        </div>
      )}
      {reject.isError && (
        <div className="mt-2">
          <ErrorNote error={reject.error} />
        </div>
      )}
    </li>
  );
}

export function PreregistrationsCard({ writable }: { writable: "loading" | "error" | boolean }) {
  useLanguage();
  const [notice, setNotice] = useState<string | null>(null);
  const q = useListPreregistrations({
    query: {
      queryKey: getListPreregistrationsQueryKey(),
      refetchInterval: 15000,
      refetchOnWindowFocus: true,
    },
  });

  const pending = (q.data ?? []).filter(item => item.status === "pending");

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="nc-display text-xl font-semibold">{t("Richieste di preiscrizione")}</h2>
          <p className="mt-1 text-sm text-[var(--nc-muted)]">
            {t("Nuovi utenti che hanno compilato il modulo di iscrizione. Attiva credenziali e piano dopo la verifica amministrativa.")}
          </p>
        </div>
        {q.isSuccess && (
          <span
            className={`nc-mono rounded-full px-3 py-1 text-xs font-semibold ${
              pending.length ? "bg-[var(--nc-wheat)] text-[var(--nc-ink)]" : "bg-[#e3eedb] text-[var(--nc-leaf)]"
            }`}
            data-testid="badge-pending-preregistrations"
          >
            {pending.length} {t("in attesa")}
          </span>
        )}
      </div>

      {notice && (
        <div className="mt-3">
          <OkNote>{notice}</OkNote>
        </div>
      )}

      <div className="mt-3">
        {q.isPending ? (
          <Skeleton rows={2} />
        ) : q.isError ? (
          <ErrorNote error={q.error} onRetry={() => void q.refetch()} />
        ) : pending.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--nc-line)] px-4 py-4 text-sm text-[var(--nc-muted)]">
            {t("Nessuna richiesta di preiscrizione in attesa.")}
          </p>
        ) : (
          <ul className="divide-y divide-[var(--nc-line)]">
            {pending.map(item => (
              <PreregRow key={item.id} item={item} writable={writable === true} onDone={setNotice} />
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
