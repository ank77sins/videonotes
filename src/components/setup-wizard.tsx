"use client";

import { useState } from "react";
import { CheckCircle2, Loader2, ShieldCheck, SkipForward, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DEFAULT_SETTINGS,
  PROVIDER_BASE_URLS,
  toLlmConfig,
  type Settings,
} from "@/lib/settings";
import type { LlmProvider } from "@/lib/types";

const PROVIDERS: { value: LlmProvider; label: string; hint: string }[] = [
  { value: "nvidia", label: "NVIDIA NIM (fastest)", hint: "Free API key from build.nvidia.com." },
  { value: "groq", label: "Groq (very fast)", hint: "Free API key from console.groq.com." },
  { value: "gemini", label: "Google Gemini", hint: "Free API key from Google AI Studio." },
  { value: "openrouter", label: "OpenRouter", hint: "Many models, some free." },
  { value: "freellmapi", label: "FreeLLMAPI (free)", hint: "Free LLM API. Falls back automatically." },
  { value: "custom", label: "Custom / free LLM API", hint: "Any OpenAI-compatible endpoint." },
  { value: "ollama", label: "Ollama (local)", hint: "Runs on your machine, fully private." },
];

interface ModelScore {
  model: string;
  ok: boolean;
  score: number;
  strength: string;
  latencyMs: number | null;
  error?: string;
}

type BenchState =
  | { kind: "idle" }
  | { kind: "running" }
  | { kind: "done"; best: string | null; results: ModelScore[]; error?: string };

export function SetupWizard({
  onDone,
  onSkip,
}: {
  onDone: (settings: Settings) => void;
  onSkip: () => void;
}) {
  const [draft, setDraft] = useState<Settings>({
    ...DEFAULT_SETTINGS,
    provider: "nvidia",
    baseUrl: PROVIDER_BASE_URLS.nvidia ?? "",
  });
  const [bench, setBench] = useState<BenchState>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);

  const needsKey = draft.provider !== "ollama";
  const canVerify =
    draft.provider === "ollama" || (needsKey && Boolean(draft.apiKey.trim()));

  const runVerify = async () => {
    setError(null);
    setBench({ kind: "running" });
    try {
      const res = await fetch("/api/llm/benchmark", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ llm: toLlmConfig(draft) }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        best?: string | null;
        results?: ModelScore[];
        error?: string;
      };
      const results = data.results ?? [];
      setBench({ kind: "done", best: data.best ?? null, results, error: data.error });
      if (data.best) setDraft((prev) => ({ ...prev, model: data.best as string }));
      if (!data.ok && !data.best) {
        setError(data.error ?? "No model answered. Check your key and try again.");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not test the models.";
      setBench({ kind: "done", best: null, results: [], error: message });
      setError(message);
    }
  };

  const finish = () => {
    if (!draft.model.trim() && bench.kind === "done" && bench.best) {
      onDone({ ...draft, model: bench.best });
      return;
    }
    if (!draft.model.trim()) {
      setError("Run the check first so we can pick the best model for your key.");
      return;
    }
    onDone(draft);
  };

  const provider = PROVIDERS.find((p) => p.value === draft.provider);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-5 text-primary" aria-hidden />
          <h2 className="text-lg font-semibold">Set up your AI first</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          Add a free API key or a local Ollama model. We verify it and automatically pick the
          strongest model that answers, then use it for every PDF.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2">
          <Label htmlFor="setup-provider">Provider</Label>
          <Select
            value={draft.provider}
            onValueChange={(value) => {
              const next = value as LlmProvider;
              setBench({ kind: "idle" });
              setError(null);
              setDraft({
                ...draft,
                provider: next,
                baseUrl: PROVIDER_BASE_URLS[next] ?? "",
                model: "",
              });
            }}
          >
            <SelectTrigger id="setup-provider">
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
          {provider ? <p className="text-xs text-muted-foreground">{provider.hint}</p> : null}
        </div>

        {needsKey ? (
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="setup-key">API key</Label>
            <Input
              id="setup-key"
              type="password"
              autoComplete="off"
              placeholder="Paste your key — it stays in your browser"
              value={draft.apiKey}
              onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
            />
          </div>
        ) : null}

        {draft.provider === "ollama" || draft.provider === "custom" ? (
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="setup-base">Base URL</Label>
            <Input
              id="setup-base"
              value={draft.baseUrl}
              onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              placeholder="http://localhost:11434"
            />
          </div>
        ) : null}
      </div>

      {bench.kind === "done" ? (
        <div className="space-y-2 rounded-lg border bg-muted/40 p-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            {bench.best ? (
              <>
                <CheckCircle2 className="size-4 text-emerald-600" aria-hidden />
                Best model: {bench.best}
              </>
            ) : (
              <span className="text-destructive">No model answered.</span>
            )}
          </div>
          <ul className="space-y-1 text-xs text-muted-foreground">
            {bench.results.slice(0, 6).map((result) => (
              <li key={result.model} className="flex items-center justify-between gap-2">
                <span className="truncate">{result.model}</span>
                <span>
                  {result.ok ? `${result.strength} · ${result.latencyMs ?? "?"}ms` : result.error ?? "failed"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-between">
        <Button variant="ghost" onClick={onSkip} type="button" className="gap-2">
          <SkipForward className="size-4" aria-hidden />
          Skip — use basic offline mode
        </Button>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={runVerify}
            disabled={!canVerify || bench.kind === "running"}
            type="button"
            className="gap-2"
          >
            {bench.kind === "running" ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
              <ShieldCheck className="size-4" aria-hidden />
            )}
            {bench.kind === "running" ? "Checking models…" : "Verify & pick best"}
          </Button>
          <Button onClick={finish} disabled={!draft.model.trim() && bench.kind !== "done"} type="button">
            Continue
          </Button>
        </div>
      </div>
    </div>
  );
}
