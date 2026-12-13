import { useState, type FormEvent } from "react";
import { Link } from "wouter";
import { CheckCircle2, Eye, EyeOff } from "lucide-react";
import { useSubmitPreregistration, type PreregistrationInputPlan } from "@workspace/api-client-react";
import { Brand, Btn, ErrorNote } from "./ui";
import { PublicFooter } from "./PublicPages";
import { LanguageSelector } from "../i18n/LanguageSelector";
import { t, useLanguage } from "../i18n/runtime";

const fieldClass =
  "w-full min-h-[44px] rounded-xl border border-[var(--nc-line)] bg-[#f4efe3] px-3.5 py-2 text-sm text-[var(--nc-ink)] placeholder:text-[var(--nc-muted)]/70 focus:border-[var(--nc-leaf)] focus:bg-[#fbfef8] focus:outline-none";

const labelClass = "block text-sm font-medium text-[var(--nc-ink)]";

const PLANS: Array<{ value: PreregistrationInputPlan; name: string; description: string }> = [
  {
    value: "standard",
    name: "Standard",
    description: "Fino a 50 rilievi e 50 mappe di prescrizione interpolate",
  },
  {
    value: "pro",
    name: "Pro",
    description: "Fino a 50 GB di dati di rilievi e mappe di prescrizione interpolate",
  },
];

export function PreregisterPage() {
  useLanguage();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [plan, setPlan] = useState<PreregistrationInputPlan>("standard");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [province, setProvince] = useState("");
  const [taxCode, setTaxCode] = useState("");
  const [vatNumber, setVatNumber] = useState("");
  const [clientError, setClientError] = useState<string | null>(null);

  const mutation = useSubmitPreregistration();

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setClientError(null);
    if (password.length < 8) {
      setClientError(t("La password deve contenere almeno 8 caratteri."));
      return;
    }
    if (password !== confirmPassword) {
      setClientError(t("Le password inserite non coincidono."));
      return;
    }
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(username.trim())) {
      setClientError(
        t("Lo username deve contenere da 4 a 64 caratteri (lettere, numeri, trattino o underscore, senza spazi)."),
      );
      return;
    }
    mutation.mutate({
      data: {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim(),
        username: username.trim(),
        password,
        confirmPassword,
        plan,
        phone: phone.trim(),
        address: address.trim(),
        city: city.trim(),
        province: province.trim(),
        taxCode: taxCode.trim(),
        vatNumber: vatNumber.trim() || undefined,
      },
    });
  };

  return (
    <div className="min-h-[100dvh] nc-contours">
      <header className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-5">
        <Brand />
        <LanguageSelector />
      </header>

      <main className="mx-auto w-full max-w-3xl px-4 py-4 pb-12">
        {mutation.isSuccess ? (
          <section
            className="nc-rise rounded-2xl border border-[var(--nc-line)] bg-[#fbf8f1] p-7 shadow-[0_12px_30px_-18px_rgba(31,61,43,.35)]"
            data-testid="preregister-success"
          >
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-[var(--nc-leaf)]" aria-hidden="true" />
              <div>
                <p className="nc-mono text-xs uppercase tracking-[0.18em] text-[var(--nc-wheat)]">
                  {t("Preiscrizione ricevuta")}
                </p>
                <h1 className="nc-display mt-1 text-2xl font-semibold text-[var(--nc-leaf)]">
                  {t("Richiesta inviata all’amministratore")}
                </h1>
                <p className="mt-3 text-sm leading-relaxed text-[var(--nc-ink)]/85">
                  {t("Abbiamo registrato la tua richiesta per")}{" "}
                  <strong className="break-all">{mutation.data.email}</strong>.{" "}
                  {t("Dopo le verifiche amministrative, l’amministratore attiverà le tue credenziali e il piano selezionato e riceverai conferma via email.")}
                </p>
                <div className="mt-6 flex flex-wrap gap-3">
                  <Link
                    href="/sign-in"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--nc-leaf)] px-5 py-2.5 text-sm font-semibold text-[var(--nc-paper)] hover:bg-[var(--nc-leaf-2)]"
                    data-testid="link-back-signin"
                  >
                    {t("Torna alla pagina di accesso")}
                  </Link>
                </div>
              </div>
            </div>
          </section>
        ) : (
          <section className="nc-rise rounded-2xl border border-[var(--nc-line)] bg-[#fbf8f1] p-6 sm:p-8 shadow-[0_12px_30px_-18px_rgba(31,61,43,.35)]">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <p className="nc-mono text-xs uppercase tracking-[0.18em] text-[var(--nc-wheat)]">
                  {t("Iscrizione nuovo utente")}
                </p>
                <h1 className="nc-display mt-1 text-3xl font-semibold text-[var(--nc-leaf)]">
                  {t("Richiedi l’iscrizione a NitroCrop NDVI")}
                </h1>
              </div>
              <Link
                href="/sign-in"
                className="text-sm font-semibold text-[var(--nc-leaf)] underline underline-offset-2"
                data-testid="link-already-account"
              >
                {t("Hai già un account? Accedi")}
              </Link>
            </div>
            <p className="mt-2 text-sm text-[var(--nc-muted)]">
              {t("Compila il modulo di preiscrizione. I tuoi dati verranno inoltrati all’amministratore per la conferma e l’attivazione del piano scelto.")}
            </p>

            <form className="mt-6 space-y-6" onSubmit={onSubmit} data-testid="form-preregister">
              {/* Credenziali */}
              <div className="space-y-4">
                <h2 className="nc-mono text-xs font-semibold uppercase tracking-[0.16em] text-[var(--nc-leaf)]">
                  {t("Dati di accesso")}
                </h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className={labelClass}>
                    {t("Nome")} *
                    <input
                      className={`${fieldClass} mt-1`}
                      value={firstName}
                      onChange={e => setFirstName(e.target.value)}
                      maxLength={80}
                      required
                      autoComplete="given-name"
                      data-testid="input-prereg-firstname"
                    />
                  </label>
                  <label className={labelClass}>
                    {t("Cognome")} *
                    <input
                      className={`${fieldClass} mt-1`}
                      value={lastName}
                      onChange={e => setLastName(e.target.value)}
                      maxLength={80}
                      required
                      autoComplete="family-name"
                      data-testid="input-prereg-lastname"
                    />
                  </label>
                  <label className={labelClass}>
                    {t("Email")} *
                    <input
                      className={`${fieldClass} mt-1`}
                      type="email"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      maxLength={254}
                      required
                      autoComplete="email"
                      placeholder="nome@azienda.it"
                      data-testid="input-prereg-email"
                    />
                  </label>
                  <label className={labelClass}>
                    {t("Username")} *
                    <input
                      className={`${fieldClass} mt-1`}
                      value={username}
                      onChange={e => setUsername(e.target.value)}
                      minLength={4}
                      maxLength={64}
                      required
                      autoComplete="username"
                      placeholder="es. mario_rossi"
                      data-testid="input-prereg-username"
                    />
                  </label>
                  <label className={labelClass}>
                    {t("Password")} *
                    <div className="relative mt-1">
                      <input
                        className={`${fieldClass} pr-10`}
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                        minLength={8}
                        maxLength={128}
                        required
                        autoComplete="new-password"
                        placeholder={t("Almeno 8 caratteri")}
                        data-testid="input-prereg-password"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(v => !v)}
                        aria-label={showPassword ? t("Nascondi password") : t("Mostra password")}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--nc-muted)] hover:text-[var(--nc-ink)]"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </label>
                  <label className={labelClass}>
                    {t("Conferma password")} *
                    <input
                      className={`${fieldClass} mt-1`}
                      type={showPassword ? "text" : "password"}
                      value={confirmPassword}
                      onChange={e => setConfirmPassword(e.target.value)}
                      minLength={8}
                      maxLength={128}
                      required
                      autoComplete="new-password"
                      placeholder={t("Ripeti la password")}
                      data-testid="input-prereg-confirm-password"
                    />
                  </label>
                </div>
              </div>

              {/* Tipologia di piano */}
              <fieldset className="space-y-3 border-t border-[var(--nc-line)] pt-5">
                <legend className="nc-mono text-xs font-semibold uppercase tracking-[0.16em] text-[var(--nc-leaf)]">
                  {t("Tipologia di piano")} *
                </legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  {PLANS.map(option => {
                    const selected = plan === option.value;
                    return (
                      <label
                        key={option.value}
                        className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${
                          selected
                            ? "border-[var(--nc-leaf)] bg-[#e9f2e3] ring-1 ring-[var(--nc-leaf)]"
                            : "border-[var(--nc-line)] bg-[#f4efe3]/60 hover:bg-[#f4efe3]"
                        }`}
                        data-testid={`option-prereg-plan-${option.value}`}
                      >
                        <input
                          type="radio"
                          name="prereg-plan"
                          value={option.value}
                          checked={selected}
                          onChange={() => setPlan(option.value)}
                          className="mt-1 h-4 w-4 accent-[var(--nc-leaf)]"
                        />
                        <span className="block">
                          <span className="block text-sm font-semibold text-[var(--nc-leaf)]">
                            {option.name}
                          </span>
                          <span className="mt-1 block text-xs leading-relaxed text-[var(--nc-ink)]/80">
                            {t(option.description)}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {/* Dati anagrafici e fiscali */}
              <div className="space-y-4 border-t border-[var(--nc-line)] pt-5">
                <h2 className="nc-mono text-xs font-semibold uppercase tracking-[0.16em] text-[var(--nc-leaf)]">
                  {t("Recapiti e dati fiscali")}
                </h2>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className={labelClass}>
                    {t("Telefono")} *
                    <input
                      className={`${fieldClass} mt-1`}
                      type="tel"
                      value={phone}
                      onChange={e => setPhone(e.target.value)}
                      maxLength={40}
                      required
                      autoComplete="tel"
                      placeholder="+39 ..."
                      data-testid="input-prereg-phone"
                    />
                  </label>
                  <label className={labelClass}>
                    {t("Indirizzo")} *
                    <input
                      className={`${fieldClass} mt-1`}
                      value={address}
                      onChange={e => setAddress(e.target.value)}
                      maxLength={200}
                      required
                      autoComplete="street-address"
                      placeholder={t("Via / Piazza e numero civico")}
                      data-testid="input-prereg-address"
                    />
                  </label>
                  <label className={labelClass}>
                    {t("Comune")} *
                    <input
                      className={`${fieldClass} mt-1`}
                      value={city}
                      onChange={e => setCity(e.target.value)}
                      maxLength={120}
                      required
                      autoComplete="address-level2"
                      data-testid="input-prereg-city"
                    />
                  </label>
                  <label className={labelClass}>
                    {t("Provincia")} *
                    <input
                      className={`${fieldClass} mt-1`}
                      value={province}
                      onChange={e => setProvince(e.target.value)}
                      maxLength={80}
                      required
                      autoComplete="address-level1"
                      placeholder="es. BN"
                      data-testid="input-prereg-province"
                    />
                  </label>
                  <label className={labelClass}>
                    {t("Codice fiscale")} *
                    <input
                      className={`${fieldClass} mt-1 uppercase`}
                      value={taxCode}
                      onChange={e => setTaxCode(e.target.value)}
                      maxLength={32}
                      required
                      data-testid="input-prereg-taxcode"
                    />
                  </label>
                  <label className={labelClass}>
                    {t("Partita IVA")} <span className="font-normal text-[var(--nc-muted)]">({t("facoltativa")})</span>
                    <input
                      className={`${fieldClass} mt-1`}
                      value={vatNumber}
                      onChange={e => setVatNumber(e.target.value)}
                      maxLength={32}
                      data-testid="input-prereg-vat"
                    />
                  </label>
                </div>
              </div>

              {clientError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[var(--nc-danger)]/40 bg-[#f7e3dc] px-4 py-3 text-sm text-[var(--nc-danger)]"
                >
                  {clientError}
                </div>
              )}
              {mutation.isError && <ErrorNote error={mutation.error} />}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--nc-line)] pt-5">
                <p className="text-xs text-[var(--nc-muted)]">
                  {t("Inviando la richiesta dichiari di aver preso visione dell’")}{" "}
                  <Link href="/privacy" className="underline">
                    {t("informativa privacy")}
                  </Link>
                  .
                </p>
                <Btn type="submit" disabled={mutation.isPending} data-testid="button-prereg-submit">
                  {mutation.isPending ? t("Invio richiesta…") : t("Invia preiscrizione")}
                </Btn>
              </div>
            </form>
          </section>
        )}
      </main>

      <PublicFooter />
    </div>
  );
}
