import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { ProviderError } from "@providerkit/core";
import type { DecisionHost, DecisionModel } from "@providerkit/core/decisions";
import { useProvidersStore } from "@/modules/providers/ui";
import { Button } from "@/components/Button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PasswordField } from "@/components/PasswordField";
import { Select } from "@/components/Select";
import { Switch } from "@/components/Switch";
import { TextField } from "@/components/TextField";
import { useStoredItem } from "@/components/useStoredItem";
import { i18n } from "@/i18n";
import { formatMoney } from "@/lib/format";
import {
  JEV_HOSTS,
  JEV_HOST_IDS,
  listOpenCodeJevModels,
  listOpenRouterExecutorModels,
  openRouterBalance,
} from "../hosts";
import {
  activeJevEntry,
  isJevEntryReady,
  isKeylessJev,
  jevSettingsItem,
  removeJevKey,
  saveJevKey,
  setActiveJev,
  setJevEnabled,
} from "../settings";
import type { JevEntry } from "../settings";

/** A key check that never answers must not strand the button. */
const KEY_CHECK_TIMEOUT_MS = 10_000;

/** A failed key check, in words that say what to fix. */
function checkError(e: unknown, host: DecisionHost): string {
  const name = JEV_HOSTS[host].label;
  // Our own 10 s cap aborts the check with a bare TimeoutError, not a ProviderError.
  const timedOut = e instanceof Error && e.name === "TimeoutError";
  const kind = e instanceof ProviderError ? e.kind : timedOut ? "timeout" : undefined;
  if (kind === "auth") {
    return host === "cloudflare"
      ? i18n.t("settings.jev.error.authCloudflare")
      : i18n.t("settings.jev.error.auth", { host: name });
  }
  if (kind === "quota") return i18n.t("settings.jev.error.quota", { host: name });
  if (kind === "rate" || kind === "overload")
    return i18n.t("settings.jev.error.busy", { host: name });
  if (kind === "network" || kind === "timeout" || kind === "aborted") {
    return i18n.t("settings.jev.error.network", { host: name });
  }
  return i18n.t("settings.jev.error.other", {
    host: name,
    detail: e instanceof Error ? e.message : String(e),
  });
}

function entryHostLabel(entry: JevEntry): string {
  if ((entry.host === "opencode" || entry.host === "openrouter") && entry.model) {
    return `${JEV_HOSTS[entry.host].label} · ${entry.model}`;
  }
  return JEV_HOSTS[entry.host].label;
}

function entryTitle(entry: JevEntry, ready: boolean, usesConnectedProvider: boolean): string {
  const host = entryHostLabel(entry);
  if (!ready) {
    return i18n.t("settings.jev.savedMissingProvider", { host });
  }
  if (entry.apiKey) {
    return i18n.t("settings.jev.savedAs", { host, last4: entry.apiKey.slice(-4) });
  }
  if (usesConnectedProvider) {
    return i18n.t("settings.jev.savedProviderAuth", { host });
  }
  return i18n.t("settings.jev.savedFree", { host });
}

function keyFieldLabel(host: DecisionHost, keyOptional: boolean): string {
  if (host === "cloudflare") return i18n.t("settings.jev.token");
  if (keyOptional) return i18n.t("settings.jev.keyOptional");
  return i18n.t("settings.jev.key");
}

function submitButtonLabel(checking: boolean, keyOptional: boolean, apiKey: string): string {
  if (checking) return i18n.t("settings.jev.checking");
  if (keyOptional && !apiKey.trim()) return i18n.t("settings.jev.saveFree");
  return i18n.t("settings.jev.save");
}

/**
 * Jev's setup under the provider list: saved decision options (with active
 * selection like normal providers), the switch, spend, and the form to add or
 * update a decision host/model.
 */
export function JevSection() {
  const { t } = useTranslation();
  const saved = useStoredItem(jevSettingsItem);
  const active = activeJevEntry(saved);
  const openRouterProvider = useProvidersStore((s) =>
    s.providers.find((p) => p.id === "openrouter"),
  );
  const openCodeProvider = useProvidersStore((s) => s.providers.find((p) => p.id === "opencode"));
  const openRouterKey = openRouterProvider?.apiKey;
  const openCodeKey = openCodeProvider?.apiKey;
  const openRouterConnected = Boolean(openRouterProvider?.apiKey || openRouterProvider?.auth);
  const openCodeConnected = Boolean(openCodeProvider?.apiKey || openCodeProvider?.auth);

  const [editing, setEditing] = useState(false);
  const [host, setHost] = useState<DecisionHost>(active?.host ?? "opencode");
  const [openCodeModel, setOpenCodeModel] = useState<string>(
    active?.host === "opencode" ? (active.model ?? "") : "",
  );
  const [openRouterModel, setOpenRouterModel] = useState<string>(
    active?.host === "openrouter" ? (active.model ?? "") : "",
  );
  const [liveModels, setLiveModels] = useState<{
    requestKey: string;
    host: DecisionHost;
    models: readonly DecisionModel[];
    error: string | null;
  } | null>(null);
  const [modelsAttempt, setModelsAttempt] = useState(0);
  const [apiKey, setApiKey] = useState("");
  const [accountId, setAccountId] = useState(active?.accountId ?? "");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [balance, setBalance] = useState<number | undefined>();

  const openRouterSavedKey =
    saved?.entries.find((e) => e.host === "openrouter" && e.apiKey)?.apiKey || openRouterKey;
  const openCodeSavedKey =
    saved?.entries.find((e) => e.host === "opencode" && e.apiKey)?.apiKey || openCodeKey;
  useEffect(() => {
    if (!openRouterSavedKey) return;
    let live = true;
    void openRouterBalance(openRouterSavedKey).then((b) => live && setBalance(b));
    return () => {
      live = false;
    };
  }, [openRouterSavedKey]);

  const showForm = !saved || editing;
  const hasModelCatalog = host === "opencode" || host === "openrouter";
  const catalogKey =
    host === "opencode" ? apiKey.trim() || openCodeSavedKey : apiKey.trim() || openRouterSavedKey;
  const catalogRequestKey = `${host}:${catalogKey ?? ""}:${modelsAttempt}`;
  useEffect(() => {
    if (!showForm || !hasModelCatalog) return;
    const controller = new AbortController();
    const request =
      host === "opencode"
        ? listOpenCodeJevModels(catalogKey, controller.signal)
        : listOpenRouterExecutorModels(catalogKey, controller.signal);
    void request
      .then((models) => {
        if (controller.signal.aborted) return;
        setLiveModels({ requestKey: catalogRequestKey, host, models, error: null });
        if (host === "opencode") {
          setOpenCodeModel((prev) => (prev ? prev : (models[0]?.id ?? "")));
        } else {
          setOpenRouterModel((prev) => (prev ? prev : (models[0]?.id ?? "")));
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setLiveModels({
          requestKey: catalogRequestKey,
          host,
          models: [],
          error: i18n.t("settings.jev.modelsFailed"),
        });
      });
    return () => {
      controller.abort();
    };
  }, [showForm, hasModelCatalog, host, catalogKey, catalogRequestKey]);

  const info = JEV_HOSTS[host];
  const effectiveModel =
    host === "opencode"
      ? openCodeModel.trim()
      : host === "openrouter"
        ? openRouterModel.trim()
        : undefined;
  const modelsLoading = showForm && hasModelCatalog && liveModels?.requestKey !== catalogRequestKey;
  const currentCatalog = liveModels?.host === host ? liveModels : null;
  const catalogModels = currentCatalog?.models ?? [];
  const catalogError = modelsLoading ? null : (currentCatalog?.error ?? null);
  const keyless = isKeylessJev({ host, ...(effectiveModel ? { model: effectiveModel } : {}) });
  const providerConnected =
    (host === "opencode" && openCodeConnected) || (host === "openrouter" && openRouterConnected);
  const keyOptional = keyless || providerConnected;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const key = apiKey.trim();
    if (hasModelCatalog && !effectiveModel) {
      return setError(t("settings.jev.error.missingModel"));
    }
    if (!key && !keyOptional) return setError(t("settings.jev.error.missingKey"));
    if (host === "cloudflare" && !accountId.trim()) {
      return setError(t("settings.jev.error.missingAccount"));
    }
    setError(null);
    setChecking(true);
    try {
      await saveJevKey(
        {
          host,
          ...(key ? { apiKey: key } : {}),
          ...(host === "cloudflare" ? { accountId: accountId.trim() } : {}),
          ...(effectiveModel ? { model: effectiveModel } : {}),
        },
        AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS),
      );
      setApiKey("");
      setEditing(false);
    } catch (err) {
      setError(checkError(err, host));
    } finally {
      setChecking(false);
    }
  };

  return (
    <section className="mt-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
            {t("settings.jev.title")}
          </h2>
          <p className="mt-1 max-w-prose text-xs text-neutral-500 dark:text-neutral-400">
            {t("settings.jev.help")}
          </p>
        </div>
        {saved && (
          <div className="flex shrink-0 items-center gap-3">
            {!showForm && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setApiKey("");
                  setError(null);
                  setEditing(true);
                }}
              >
                {t("settings.jev.add")}
              </Button>
            )}
            <Switch
              checked={saved.enabled}
              onChange={(v) => void setJevEnabled(v)}
              ariaLabel={t("settings.jev.enable")}
            />
          </div>
        )}
      </div>

      {saved && (
        <ul className="arrive mt-3 flex flex-col gap-2">
          {saved.entries.map((entry) => {
            const isActive = entry.id === saved.activeId;
            const ready = isJevEntryReady(entry, {
              opencode: openCodeConnected,
              openrouter: openRouterConnected,
            });
            const usesConnectedProvider =
              !entry.apiKey &&
              ((entry.host === "opencode" && openCodeConnected) ||
                (entry.host === "openrouter" && openRouterConnected));
            const titleText = entryTitle(entry, ready, usesConnectedProvider);

            return (
              <li
                key={entry.id}
                className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm ${
                  isActive
                    ? "border-brand-500 bg-brand-50 dark:bg-brand-950"
                    : "border-neutral-200 dark:border-neutral-800"
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-medium text-neutral-800 dark:text-neutral-200">
                    <span className="truncate">{titleText}</span>
                    {isActive && (
                      <span className="shrink-0 rounded border border-brand-200 bg-white px-1.5 py-px text-[10px] font-medium text-brand-700 dark:border-brand-800 dark:bg-neutral-900 dark:text-brand-300">
                        {t("providerList.active")}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                    <span className="telemetry">
                      {t("settings.jev.spent", { cost: formatMoney(entry.spent) })}
                    </span>
                    {entry.host === "openrouter" && balance !== undefined && (
                      <>
                        {" · "}
                        <span className="telemetry">
                          {t("settings.jev.balance", { cost: formatMoney(balance) })}
                        </span>
                      </>
                    )}
                    {" · "}
                    <a
                      href={JEV_HOSTS[entry.host].usageUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-brand-600 hover:underline dark:text-brand-400"
                    >
                      {t("settings.jev.usageLink", { host: JEV_HOSTS[entry.host].label })}
                    </a>
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {!isActive && ready && (
                    <Button variant="ghost" size="sm" onClick={() => void setActiveJev(entry.id)}>
                      {t("providerList.setActive")}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setHost(entry.host);
                      if (entry.host === "opencode") {
                        setOpenCodeModel(entry.model ?? "");
                      } else if (entry.host === "openrouter") {
                        setOpenRouterModel(entry.model ?? "");
                      }
                      setAccountId(entry.accountId ?? "");
                      setApiKey("");
                      setError(null);
                      setEditing(true);
                    }}
                  >
                    {t("settings.jev.change")}
                  </Button>
                  <ConfirmDialog
                    trigger={
                      <Button variant="ghost" size="sm">
                        {t("settings.jev.remove")}
                      </Button>
                    }
                    title={t("settings.jev.removeTitle")}
                    description={t("settings.jev.removeBody")}
                    onConfirm={() => void removeJevKey(entry.id)}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {showForm && (
        <form onSubmit={onSubmit} className="arrive mt-3 flex max-w-md flex-col gap-3">
          <Select
            label={t("settings.jev.host")}
            value={host}
            onChange={(v) => {
              const next = JEV_HOST_IDS.find((id) => id === v);
              if (next) setHost(next);
              setError(null);
            }}
            options={JEV_HOST_IDS.map((id) => ({ value: id, label: JEV_HOSTS[id].label }))}
          />
          {hasModelCatalog && (
            <div className="flex flex-col gap-1.5">
              {modelsLoading && catalogModels.length === 0 ? (
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  {t("enginePicker.loadingModels")}
                </p>
              ) : catalogModels.length > 0 ? (
                <>
                  <Select
                    label={t("settings.jev.model")}
                    value={host === "opencode" ? openCodeModel : openRouterModel}
                    onChange={(v) => {
                      if (host === "opencode") setOpenCodeModel(v);
                      else setOpenRouterModel(v);
                      setError(null);
                    }}
                    options={[
                      ...(effectiveModel && !catalogModels.some((m) => m.id === effectiveModel)
                        ? [{ value: effectiveModel, label: effectiveModel }]
                        : []),
                      ...catalogModels.map((m) => ({
                        value: m.id,
                        label:
                          host === "opencode" && m.id.endsWith("-free")
                            ? t("settings.jev.modelFree", { model: m.id })
                            : m.name && m.name !== m.id
                              ? `${m.name} (${m.id})`
                              : m.id,
                      })),
                    ]}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="self-start"
                    disabled={modelsLoading}
                    onClick={() => setModelsAttempt((n) => n + 1)}
                  >
                    {t(
                      modelsLoading
                        ? "enginePicker.refreshingModels"
                        : "enginePicker.refreshModels",
                    )}
                  </Button>
                </>
              ) : (
                <>
                  <TextField
                    label={t("settings.jev.model")}
                    value={host === "opencode" ? openCodeModel : openRouterModel}
                    onChange={(e) => {
                      if (host === "opencode") setOpenCodeModel(e.target.value);
                      else setOpenRouterModel(e.target.value);
                      setError(null);
                    }}
                    placeholder={t("modelPicker.freeTextPlaceholder")}
                    spellCheck={false}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <p
                      role={catalogError ? "alert" : "status"}
                      className="text-xs text-neutral-500 dark:text-neutral-400"
                    >
                      {catalogError ?? t("settings.jev.modelsEmpty")}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      disabled={modelsLoading}
                      onClick={() => setModelsAttempt((n) => n + 1)}
                    >
                      {t("enginePicker.refreshModels")}
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
          <PasswordField
            label={keyFieldLabel(host, keyOptional)}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            autoComplete="off"
            hint={
              providerConnected && !apiKey ? (
                <span>{t("settings.jev.usingConnectedProvider", { host: info.label })}</span>
              ) : keyless && !apiKey ? (
                <span>{t("settings.jev.freeNoKeyHint")}</span>
              ) : (
                <a
                  className="text-brand-600 hover:underline dark:text-brand-400"
                  href={info.keyUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("settings.jev.keyGet", { host: info.label })}
                </a>
              )
            }
          />
          {host === "openrouter" && openRouterKey && !apiKey && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => setApiKey(openRouterKey)}
            >
              {t("settings.jev.useOpenRouter")}
            </Button>
          )}
          {host === "opencode" && openCodeKey && !apiKey && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={() => setApiKey(openCodeKey)}
            >
              {t("settings.jev.useOpenCode")}
            </Button>
          )}
          {host === "cloudflare" && (
            <TextField
              label={t("settings.jev.accountId")}
              hint={t("settings.jev.accountIdHint")}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              spellCheck={false}
            />
          )}
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            {t(`settings.jev.privacy.${host}`)}
          </p>
          {error && (
            <div
              role="alert"
              className="arrive rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200"
            >
              {error}
            </div>
          )}
          <div className="flex gap-2">
            <Button type="submit" disabled={checking}>
              {submitButtonLabel(checking, keyOptional, apiKey)}
            </Button>
            {editing && (
              <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
                {t("common.cancel")}
              </Button>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
