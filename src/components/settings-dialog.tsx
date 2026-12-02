"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DEFAULT_SETTINGS, PROVIDER_BASE_URLS, PROVIDER_MODELS, toLlmConfig, type Settings } from "@/lib/settings";
import type { LlmProvider } from "@/lib/types";

const PROVIDERS: { value: LlmProvider; label: string; hint: string }[] = [
  { value: "nvidia", label: "NVIDIA NIM (fastest)", hint: "Free API key from build.nvidia.com. Very fast hosted models." },
  { value: "groq", label: "Groq (very fast)", hint: "Free API key from console.groq.com. Fastest hosted inference." },
  { value: "gemini", label: "Google Gemini", hint: "Free API key from Google AI Studio." },
  { value: "openrouter", label: "OpenRouter", hint: "Many models, some free." },
  { value: "freellmapi", label: "FreeLLMAPI (free)", hint: "Free LLM API. Free key from freellmapi.com. Falls back to other models automatically." },
  { value: "custom", label: "Custom / free LLM API", hint: "Any OpenAI-compatible endpoint: paste the base URL, key and model." },
  { value: "ollama", label: "Ollama (local)", hint: "Runs on your machine. Slower on CPU, fully private." },
  { value: "none", label: "No AI (basic mode)", hint: "Offline extractive summaries. No key needed." },
];

const MODEL_HINTS: Record<LlmProvider, string> = {
  none: "",
  gemini: PROVIDER_MODELS.gemini ?? "",
  groq: PROVIDER_MODELS.groq ?? "",
  openrouter: PROVIDER_MODELS.openrouter ?? "",
  nvidia: PROVIDER_MODELS.nvidia ?? "",
  freellmapi: PROVIDER_MODELS.freellmapi ?? "",
  custom: "auto",
  ollama: PROVIDER_MODELS.ollama ?? "",
};

function isCloudProvider(provider: LlmProvider): boolean {
  return provider !== "none" && provider !== "ollama";
}

function canListModels(provider: LlmProvider): boolean {
  return (
    provider === "ollama" ||
    provider === "custom" ||
    provider === "nvidia" ||
    provider === "groq" ||
    provider === "openrouter" ||
    provider === "freellmapi"
  );
}

type TestState = { kind: "idle" } | { kind: "testing" } | { kind: "ok"; reply: string } | { kind: "error"; error: string };

interface ModelScore {
  model: string;
  ok: boolean;
  score: number;
  strength: string;
  latencyMs: number | null;
  reply?: string;
  error?: string;
}

type BenchState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "done"; best: string | null; results: ModelScore[]; error?: string };

export function SettingsDialog({
  settings,
  onSave,
  open,
  onOpenChange,
}: {
  settings: Settings;
  onSave: (s: Settings) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [test, setTest] = useState<TestState>({ kind: "idle" });
  const [bench, setBench] = useState<BenchState>({ kind: "idle" });
  const [models, setModels] = useState<string[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setTest({ kind: "idle" });
      setBench({ kind: "idle" });
    }
  }, [open, settings]);

  const provider = PROVIDERS.find((p) => p.value === draft.provider);
  const needsKey = draft.provider !== "none" && draft.provider !== "ollama";

  const effectiveModel =
    draft.model?.trim() ||
    (models.length && canListModels(draft.provider) ? models[0] : "");

  const fetchModels = async () => {
    setLoadingModels(true);
    setModelsError(null);
    try {
      const res = await fetch("/api/llm/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: draft.provider,
          baseUrl: draft.baseUrl,
          apiKey: draft.apiKey,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; models?: string[]; error?: string };
      if (data.ok) {
        const list = data.models ?? [];
        setModels(list);
        if (!list.length) {
          setModelsError(
            draft.provider === "ollama"
              ? "Ollama is running but has no models. Run `ollama pull qwen2.5:7b`."
              : "No models returned. Type the model name instead.",
          );
        } else {
          setDraft((prev) =>
            prev.model && list.includes(prev.model) ? prev : { ...prev, model: list[0] },
          );
        }
      } else {
        setModels([]);
        setModelsError(data.error ?? "Could not list models.");
      }
    } catch (err) {
      setModels([]);
      setModelsError(err instanceof Error ? err.message : "Could not list models.");
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    if (open && draft.provider === "ollama") void fetchModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draft.provider]);

  const save = () => {
    onSave({ ...draft, model: effectiveModel });
    onOpenChange(false);
  };

  const runTest = async () => {
    setTest({ kind: "testing" });
    try {
      const res = await fetch("/api/llm/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ llm: toLlmConfig({ ...draft, model: effectiveModel }) }),
      });
      const data = (await res.json()) as { ok?: boolean; reply?: string; error?: string };
      if (data.ok) setTest({ kind: "ok", reply: data.reply ?? "" });
      else setTest({ kind: "error", error: data.error ?? "Connection failed." });
    } catch (err) {
      setTest({ kind: "error", error: err instanceof Error ? err.message : "Connection failed." });
    }
  };

  const runBenchmark = async () => {
    setBench({ kind: "running" });
    try {
      const res = await fetch("/api/llm/benchmark", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ llm: toLlmConfig({ ...draft, model: effectiveModel }) }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        best?: string | null;
        results?: ModelScore[];
        error?: string;
      };
      const results = data.results ?? [];
      setBench({ kind: "done", best: data.best ?? null, results, error: data.error });
      if (data.best) {
        setDraft((prev) => ({ ...prev, model: data.best as string }));
      }
    } catch (err) {
      setBench({
        kind: "done",
        best: null,
        results: [],
        error: err instanceof Error ? err.message : "Could not test the models.",
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>AI provider</DialogTitle>
          <DialogDescription>
            Keys are stored in your browser only and sent per request. They are never saved on the
            server.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto overflow-x-hidden pr-1">
          <div className="space-y-2">
            <Label htmlFor="provider">Provider</Label>
            <Select
              value={draft.provider}
              onValueChange={(v) => {
                const next = v as LlmProvider;
                setModels([]);
                setModelsError(null);
                setDraft({
                  ...draft,
                  provider: next,
                  baseUrl: PROVIDER_BASE_URLS[next] ?? "",
                  model: "",
                });
              }}
            >
              <SelectTrigger id="provider">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROVIDERS.map((p) => (
                  <SelectItem key={p.value} value={p.value}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {provider?.hint ? <p className="text-xs text-muted-foreground">{provider.hint}</p> : null}
          </div>

          {needsKey ? (
            <div className="space-y-2">
              <Label htmlFor="apiKey">
                API key{draft.provider === "custom" ? " (optional for local servers)" : ""}
              </Label>
              <Input
                id="apiKey"
                type="password"
                autoComplete="off"
                placeholder="Paste your key"
                value={draft.apiKey}
                onChange={(e) => {
                  setModels([]);
                  setModelsError(null);
                  setDraft({ ...draft, apiKey: e.target.value });
                }}
                onBlur={() => {
                  if (canListModels(draft.provider) && draft.baseUrl.trim() && draft.apiKey.trim()) {
                    void fetchModels();
                  }
                }}
              />
            </div>
          ) : null}

          {draft.provider === "ollama" ? (
            <div className="space-y-2">
              <Label htmlFor="baseUrl">Ollama URL</Label>
              <Input
                id="baseUrl"
                type="url"
                placeholder="http://localhost:11434"
                value={draft.baseUrl}
                onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">
                Default is http://localhost:11434. The app talks to Ollama from its own server, so
                keep it running in the background.
              </p>
            </div>
          ) : null}

          {draft.provider === "custom" ? (
            <div className="space-y-2">
              <Label htmlFor="baseUrl">API base URL</Label>
              <Input
                id="baseUrl"
                type="url"
                placeholder="https://api.inferbase.ai/v1"
                value={draft.baseUrl}
                onChange={(e) => {
                  setModels([]);
                  setModelsError(null);
                  setDraft({ ...draft, baseUrl: e.target.value });
                }}
              />
              <p className="text-xs text-muted-foreground">
                Copy the <code>base_url</code> from your provider&apos;s dashboard. It usually ends
                in <code>/v1</code>. For Inferbase use{" "}
                <code>https://api.inferbase.ai/v1</code>.
              </p>
            </div>
          ) : null}

          {draft.provider !== "none" ? (
            <div className="space-y-2">
              <Label htmlFor="model">
                Model{" "}
                {draft.provider === "ollama" || draft.provider === "custom" ? "" : "(optional)"}
              </Label>
              {canListModels(draft.provider) && models.length ? (
                <Select
                  value={effectiveModel}
                  onValueChange={(v) => setDraft({ ...draft, model: v })}
                >
                  <SelectTrigger id="model">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {models.map((m) => (
                      <SelectItem key={m} value={m}>
                        {m}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id="model"
                  placeholder={MODEL_HINTS[draft.provider]}
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                />
              )}
              {canListModels(draft.provider) ? (
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  className="w-full"
                  onClick={() => void fetchModels()}
                  disabled={loadingModels}
                >
                  {loadingModels
                    ? "Loading models…"
                    : models.length
                      ? `Refresh models (${models.length})`
                      : "Load models from provider"}
                </Button>
              ) : null}
              {modelsError ? (
                <p className="text-xs text-destructive">{modelsError}</p>
              ) : canListModels(draft.provider) && models.length ? (
                <p className="text-xs text-muted-foreground">
                  {models.length} models available from this provider. Pick one from the list.
                </p>
              ) : canListModels(draft.provider) ? (
                <p className="text-xs text-muted-foreground">
                  Paste your key and base URL, then click Load models to see what you can use. You
                  can also type a model name.
                </p>
              ) : null}

              <Button
                variant="secondary"
                size="sm"
                type="button"
                className="w-full"
                onClick={() => void runBenchmark()}
                disabled={bench.kind === "running" || !draft.apiKey.trim()}
              >
                {bench.kind === "running"
                  ? "Testing every model…"
                  : "Test all models & auto-pick the best"}
              </Button>
              {!draft.apiKey.trim() ? (
                <p className="text-xs text-muted-foreground">
                  Add your API key above to benchmark the models this key can reach.
                </p>
              ) : null}

              {bench.kind === "done" ? (
                <div className="w-full min-w-0 space-y-2 rounded-md border bg-muted/30 p-3">
                  {bench.best ? (
                    <p className="break-words text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      Best model: <span className="font-mono">{bench.best}</span> — selected for you.
                    </p>
                  ) : (
                    <p className="break-words text-xs text-destructive">
                      {bench.error ?? "No model answered with this key."}
                    </p>
                  )}
                  {bench.results.length ? (
                    <ul className="max-h-64 space-y-2 overflow-y-auto pr-1">
                      {bench.results.map((result) => (
                        <li key={result.model} className="min-w-0 space-y-1">
                          <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
                            <span className="min-w-0 flex-1 truncate font-mono" title={result.model}>
                              {result.model}
                            </span>
                            <span
                              className={
                                result.ok
                                  ? "shrink-0 whitespace-nowrap tabular-nums text-emerald-600 dark:text-emerald-400"
                                  : "shrink-0 whitespace-nowrap tabular-nums text-destructive"
                              }
                            >
                              {result.ok ? `${result.strength} · ${result.score}%` : "failed"}
                              {result.ok && result.latencyMs !== null
                                ? ` · ${(result.latencyMs / 1000).toFixed(1)}s`
                                : ""}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className={
                                result.ok
                                  ? "h-full rounded-full bg-emerald-500"
                                  : "h-full rounded-full bg-destructive/60"
                              }
                              style={{ width: `${result.ok ? Math.max(4, result.score) : 100}%` }}
                            />
                          </div>
                          {!result.ok && result.error ? (
                            <p className="truncate text-[11px] text-muted-foreground" title={result.error}>
                              {result.error}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    Strength % = works (40) + speed (40) + clean answer (20). Only chat models are
                    tested. Excellent ≥ 90, Strong ≥ 75, Good ≥ 60, Fair ≥ 40.
                  </p>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {test.kind === "ok" ? (
          <p className="text-xs text-emerald-600 dark:text-emerald-400">
            Connected — model replied “{test.reply || "ok"}”.
          </p>
        ) : null}
        {test.kind === "error" ? (
          <p className="text-xs text-destructive">Couldn&apos;t connect: {test.error}</p>
        ) : null}

        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" onClick={() => setDraft({ ...DEFAULT_SETTINGS })} type="button">
            Reset
          </Button>
          <div className="flex items-center gap-2">
            {draft.provider !== "none" ? (
              <Button
                variant="outline"
                type="button"
                onClick={runTest}
                disabled={test.kind === "testing"}
              >
                {test.kind === "testing" ? "Testing…" : "Test connection"}
              </Button>
            ) : null}
            <Button onClick={save}>Save</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
