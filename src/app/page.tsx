"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { FileText, History, Settings as SettingsIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { UrlForm, type LoadedVideo, type HealthReport } from "@/components/url-form";
import { StudyBriefWizard } from "@/components/study-brief-wizard";
import { SetupWizard } from "@/components/setup-wizard";
import { ProgressView } from "@/components/progress-view";
import { SettingsDialog } from "@/components/settings-dialog";
import {
  DEFAULT_SETTINGS,
  isAiEnabled,
  loadSettings,
  saveSettings,
  toLlmConfig,
  type Settings,
} from "@/lib/settings";
import type { PdfOptions } from "@/lib/types";

type Step = "setup" | "link" | "brief" | "progress";

const STEPS: { key: Step; label: string }[] = [
  { key: "link", label: "Link" },
  { key: "brief", label: "Study brief" },
  { key: "progress", label: "PDF" },
];

const ONBOARDED_KEY = "ytpdf.onboarded.v1";

export default function Home() {
  const [step, setStep] = useState<Step>("link");
  const [video, setVideo] = useState<LoadedVideo | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    const loaded = loadSettings();
    setSettings(loaded);
    try {
      const onboarded = window.localStorage.getItem(ONBOARDED_KEY);
      if (!onboarded && loaded.provider === "none") setStep("setup");
    } catch {
      // storage unavailable; keep the default step
    }
  }, []);

  const saveSettingsAndClose = (next: Settings) => {
    saveSettings(next);
    setSettings(next);
    toast.success("AI settings saved");
  };

  const completeSetup = (next: Settings) => {
    saveSettings(next);
    setSettings(next);
    try {
      window.localStorage.setItem(ONBOARDED_KEY, "1");
    } catch {
      // ignore
    }
    setStep("link");
    toast.success("AI is ready — paste a video link to begin.");
  };

  const skipSetup = () => {
    try {
      window.localStorage.setItem(ONBOARDED_KEY, "1");
    } catch {
      // ignore
    }
    setStep("link");
    toast.message("Continuing in basic offline mode. You can add a key later in AI settings.");
  };

  const handleModelHealth = (report: HealthReport) => {
    if (!report.ok) {
      toast.warning(
        `The AI model did not answer. ${report.error ?? "The PDF will fall back to device-only notes."}`,
      );
      return;
    }
    if (report.model && report.model !== settings.model) {
      const next: Settings = {
        ...settings,
        model: report.model,
        fallbackModels: report.fallbacks.filter((model) => model !== report.model),
      };
      saveSettings(next);
      setSettings(next);
      toast.success(`Switched to "${report.model}" — the previous model did not answer.`);
    } else {
      const next: Settings = {
        ...settings,
        fallbackModels: report.fallbacks.filter((model) => model !== settings.model),
      };
      saveSettings(next);
      setSettings(next);
    }
  };

  const handleGenerate = async (options: PdfOptions) => {
    if (!video) return;
    setGenerating(true);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          meta: video.meta,
          segments: video.segments,
          options,
          llm: toLlmConfig(settings),
          cookies: video.cookies,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast.error(data.error ?? "Could not start generation.");
        return;
      }
      setJobId(data.id as string);
      setStep("progress");
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setGenerating(false);
    }
  };

  const handleRetry = async (failedId: string) => {
    try {
      const res = await fetch(`/api/jobs/${failedId}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ llm: toLlmConfig(settings) }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast.error(data.error ?? "Could not retry this job.");
        return;
      }
      setJobId(data.id as string);
      toast.success("Restarted with your saved transcript");
    } catch {
      toast.error("Network error while retrying.");
    }
  };

  const reset = () => {
    setVideo(null);
    setJobId(null);
    setStep("link");
  };

  const activeIndex = STEPS.findIndex((s) => s.key === step);

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <Link href="/" className="flex items-center gap-2 font-semibold">
            <FileText className="size-5 text-primary" aria-hidden />
            VideoNotes
          </Link>
          <div className="flex items-center gap-1">
            <Button asChild variant="ghost" size="sm" className="gap-2">
              <Link href="/history" aria-label="PDF history">
                <History className="size-4" aria-hidden />
                <span className="hidden sm:inline">History</span>
              </Link>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="gap-2"
              aria-label="AI settings"
              onClick={() => setSettingsOpen(true)}
            >
              <SettingsIcon className="size-4" aria-hidden />
              <span className="hidden sm:inline">AI settings</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-10 sm:py-14">
        <div className="mb-8 space-y-3">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            {step === "setup" ? "Get set up" : "Turn a YouTube video into a study PDF"}
          </h1>
          <p className="text-muted-foreground">
            {step === "setup"
              ? "Connect your AI once, then every PDF is tailored to your subject, exam and format."
              : "Paste a link, tell us what you are studying for, and download a PDF built for you."}
          </p>
        </div>

        {step !== "setup" ? (
          <ol className="mb-8 flex items-center gap-3 text-sm" aria-label="Progress">
            {STEPS.map((s, i) => (
              <li key={s.key} className="flex items-center gap-3">
                <span
                  className={`flex items-center gap-2 ${i <= activeIndex ? "text-foreground" : "text-muted-foreground/60"}`}
                >
                  <span
                    className={`flex size-6 items-center justify-center rounded-full border text-xs ${
                      i <= activeIndex ? "border-primary bg-primary text-primary-foreground" : ""
                    }`}
                  >
                    {i + 1}
                  </span>
                  {s.label}
                </span>
                {i < STEPS.length - 1 ? <span className="h-px w-6 bg-border" aria-hidden /> : null}
              </li>
            ))}
          </ol>
        ) : null}

        <Card>
          <CardContent>
            {step === "setup" ? (
              <SetupWizard onDone={completeSetup} onSkip={skipSetup} />
            ) : null}

            {step === "link" ? (
              <UrlForm
                llm={isAiEnabled(settings) ? toLlmConfig(settings) : null}
                onModelHealth={handleModelHealth}
                onLoaded={(v) => {
                  setVideo(v);
                  setStep("brief");
                }}
              />
            ) : null}

            {step === "brief" && video ? (
              <StudyBriefWizard
                video={video}
                llm={isAiEnabled(settings) ? toLlmConfig(settings) : null}
                generating={generating}
                onBack={() => setStep("link")}
                onGenerate={handleGenerate}
              />
            ) : null}

            {step === "progress" && jobId ? (
              <ProgressView jobId={jobId} onReset={reset} onRetry={handleRetry} />
            ) : null}
          </CardContent>
        </Card>
      </main>

      <SettingsDialog
        settings={settings}
        onSave={saveSettingsAndClose}
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
      />
    </div>
  );
}
