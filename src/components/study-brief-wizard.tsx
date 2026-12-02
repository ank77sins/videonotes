"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  CheckCircle2,
  FileDown,
  FileText,
  Layers,
  ListChecks,
  Loader2,
  Search,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DEFAULT_OPTIONS, type LlmConfig, type PdfOptions, type StudyBrief, type StudyGoal, type StudyOutputFormat } from "@/lib/types";
import type { StudyQuestion } from "@/lib/study/question-bank";
import { normalizeBrief } from "@/lib/study/brief";
import { rememberBrief } from "@/lib/study/profile";
import type { LoadedVideo } from "./url-form";

const GOALS: { value: StudyGoal; label: string; hint: string }[] = [
  { value: "exam", label: "Competitive exam", hint: "High-yield facts, dates and likely questions." },
  { value: "revision", label: "Quick revision", hint: "Compressed, only the essentials." },
  { value: "general", label: "General learning", hint: "Clear, accurate study notes." },
  { value: "research", label: "Deep research", hint: "Mechanisms, evidence and caveats." },
];

const FORMATS: { value: StudyOutputFormat; label: string; hint: string }[] = [
  { value: "cheatsheet", label: "Ultra-dense cheatsheet", hint: "Tables and key-value facts." },
  { value: "summary", label: "Detailed summary", hint: "Structured paragraphs and bullets." },
  { value: "flashcards", label: "Flashcards", hint: "Q/A pairs for Anki or Quizlet." },
  { value: "quiz", label: "MCQ quiz", hint: "Multiple choice with an answer key." },
];

const LEVELS = ["high-school", "college-exam", "university", "expert"];
const STEPS = ["Subject", "Your needs", "Research", "Format"];

function styleFor(format: StudyOutputFormat): PdfOptions["style"] {
  if (format === "quiz" || format === "flashcards") return "qa";
  if (format === "cheatsheet") return "study-guide";
  return "notes";
}

export function StudyBriefWizard({
  video,
  llm,
  generating,
  onBack,
  onGenerate,
}: {
  video: LoadedVideo;
  llm: LlmConfig | null;
  generating: boolean;
  onBack: () => void;
  onGenerate: (options: PdfOptions) => void;
}) {
  const [step, setStep] = useState(0);
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState("general");
  const [goal, setGoal] = useState<StudyGoal>("general");
  const [exam, setExam] = useState("");
  const [level, setLevel] = useState("college-exam");
  const [language, setLanguage] = useState("English");
  const [outputFormat, setOutputFormat] = useState<StudyOutputFormat>("summary");
  const [depth, setDepth] = useState<PdfOptions["depth"]>("standard");
  const [includeAnswerKey, setIncludeAnswerKey] = useState(true);

  const [questions, setQuestions] = useState<StudyQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [extraFocus, setExtraFocus] = useState("");
  const [loadingQuestions, setLoadingQuestions] = useState(false);

  const [facts, setFacts] = useState("");
  const [sources, setSources] = useState<{ title: string; url: string }[]>([]);
  const [researching, setResearching] = useState(false);
  const [researchDone, setResearchDone] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const bootstrapped = useRef(false);

  const excerpt = useMemo(() => (video.text || "").slice(0, 1500), [video.text]);

  const loadQuestions = async (nextSubject: string, nextCategory: string) => {
    setLoadingQuestions(true);
    try {
      const res = await fetch("/api/study/questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: nextSubject,
          category: nextCategory,
          title: video.meta.title,
          channel: video.meta.channel,
          excerpt,
          llm,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; questions?: StudyQuestion[]; category?: string };
      if (data.ok && data.questions?.length) {
        setQuestions(data.questions);
        if (data.category) setCategory(data.category);
      }
    } catch {
      // the static bank is returned by the route; nothing else to do
    } finally {
      setLoadingQuestions(false);
    }
  };

  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    setLoadingQuestions(true);
    void (async () => {
      try {
        const res = await fetch("/api/study/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: video.meta.title,
            channel: video.meta.channel,
            excerpt,
            llm,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          subject?: string;
          category?: string;
          questions?: StudyQuestion[];
        };
        const guessed = data.subject || video.meta.title;
        const guessedCategory = data.category || "general";
        setSubject(guessed);
        setCategory(guessedCategory);
        if (data.questions?.length) setQuestions(data.questions);
      } catch {
        setSubject(video.meta.title);
      } finally {
        setLoadingQuestions(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const focusPoints = useMemo(() => {
    const points: string[] = [];
    for (const question of questions) {
      const answer = answers[question.id]?.trim();
      if (answer) points.push(`${question.question} → ${answer}`);
    }
    if (extraFocus.trim()) points.push(extraFocus.trim());
    return points.slice(0, 8);
  }, [questions, answers, extraFocus]);

  const currentBrief = (): StudyBrief =>
    normalizeBrief({
      subject,
      category,
      goal,
      exam: exam.trim() || undefined,
      level,
      focusPoints,
      outputFormat,
      includeAnswerKey,
      language,
      depth,
      wikiFacts: facts,
      wikiSources: sources,
      createdAt: Date.now(),
    });

  const runResearch = async () => {
    setResearching(true);
    setError(null);
    try {
      const res = await fetch("/api/study/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brief: currentBrief(), llm }),
      });
      const data = (await res.json()) as { ok?: boolean; facts?: string; sources?: { title: string; url: string }[]; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? "Could not fetch subject research.");
        return;
      }
      setFacts(data.facts ?? "");
      setSources(data.sources ?? []);
      setResearchDone(true);
    } catch {
      setError("Network error while researching the subject.");
    } finally {
      setResearching(false);
    }
  };

  const next = () => {
    setError(null);
    if (step === 0) {
      if (!subject.trim()) {
        setError("Enter the subject so the notes match what you are studying.");
        return;
      }
      if (!questions.length && !loadingQuestions) void loadQuestions(subject, category);
    }
    if (step === 1) {
      if (goal === "exam" && !exam.trim()) {
        setError("Which exam are you preparing for?");
        return;
      }
    }
    setStep((s) => Math.min(STEPS.length - 1, s + 1));
  };

  const generate = () => {
    if (!subject.trim()) {
      setError("Enter the subject first.");
      return;
    }
    const brief = currentBrief();
    rememberBrief(brief);
    onGenerate({
      ...DEFAULT_OPTIONS,
      coverTitle: video.meta.title,
      subject: brief.subject,
      level: brief.level,
      outputFormat: brief.outputFormat,
      language: brief.language,
      depth: brief.depth,
      style: styleFor(brief.outputFormat),
      studyBrief: brief,
      mergeRepetitions: true,
      excludeFluff: true,
      deepReview: true,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={video.meta.thumbnail} alt="" className="h-16 w-28 flex-none rounded-md object-cover" />
        <div className="min-w-0">
          <p className="truncate font-medium">{video.meta.title}</p>
          <p className="truncate text-sm text-muted-foreground">{video.meta.channel}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {video.segments.length} segments · source: {video.source}
          </p>
        </div>
      </div>

      <ol className="flex items-center gap-2 text-xs" aria-label="Wizard progress">
        {STEPS.map((label, index) => (
          <li key={label} className="flex items-center gap-2">
            <span
              className={`flex size-6 items-center justify-center rounded-full border ${
                index <= step ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground"
              }`}
            >
              {index + 1}
            </span>
            <span className={index <= step ? "text-foreground" : "text-muted-foreground/60"}>{label}</span>
            {index < STEPS.length - 1 ? <span className="h-px w-4 bg-border" aria-hidden /> : null}
          </li>
        ))}
      </ol>

      {step === 0 ? (
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="subject">Subject / topic</Label>
            <Input
              id="subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="e.g. Modern Indian History"
            />
            <p className="text-xs text-muted-foreground">
              We guessed this from the video. Correct it if needed — it shapes every question and the notes.
            </p>
          </div>
          <div className="space-y-2">
            <Label>What are you using this for?</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              {GOALS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setGoal(option.value)}
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    goal === option.value ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                  }`}
                >
                  <span className="block text-sm font-medium">{option.label}</span>
                  <span className="block text-xs text-muted-foreground">{option.hint}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="level">Target level</Label>
              <Select value={level} onValueChange={setLevel}>
                <SelectTrigger id="level">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LEVELS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="language">Language</Label>
              <Input id="language" value={language} onChange={(e) => setLanguage(e.target.value)} />
            </div>
          </div>
          {goal === "exam" ? (
            <div className="space-y-2">
              <Label htmlFor="exam">Which exam?</Label>
              <Input
                id="exam"
                value={exam}
                onChange={(e) => setExam(e.target.value)}
                placeholder="e.g. SSC CGL, UPSC"
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {step === 1 ? (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Brain className="size-5 text-primary" aria-hidden />
            <h3 className="text-base font-semibold">A few questions about “{subject}”</h3>
          </div>
          <p className="text-sm text-muted-foreground">
            Answer what you can. These pin down the scope so the notes contain what you actually need.
          </p>
          {loadingQuestions ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Preparing questions…
            </p>
          ) : null}
          <div className="space-y-4">
            {questions.map((question) => (
              <div key={question.id} className="space-y-2 rounded-lg border p-3">
                <p className="text-sm font-medium">{question.question}</p>
                {question.options.length ? (
                  <div className="flex flex-wrap gap-2">
                    {question.options.map((option) => (
                      <button
                        key={option}
                        type="button"
                        onClick={() =>
                          setAnswers((prev) => ({
                            ...prev,
                            [question.id]: prev[question.id] === option ? "" : option,
                          }))
                        }
                        className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                          answers[question.id] === option
                            ? "border-primary bg-primary text-primary-foreground"
                            : "hover:bg-muted"
                        }`}
                      >
                        {option}
                      </button>
                    ))}
                  </div>
                ) : (
                  <Input
                    value={answers[question.id] ?? ""}
                    onChange={(e) => setAnswers((prev) => ({ ...prev, [question.id]: e.target.value }))}
                    placeholder={question.placeholder ?? "Type your answer"}
                  />
                )}
              </div>
            ))}
          </div>
          <div className="space-y-2">
            <Label htmlFor="extra">Anything else the notes must include or skip?</Label>
            <Textarea
              id="extra"
              value={extraFocus}
              onChange={(e) => setExtraFocus(e.target.value)}
              placeholder="e.g. focus on Acts and Governor-Generals, skip the cultural part"
              className="min-h-20"
            />
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Search className="size-5 text-primary" aria-hidden />
            <h3 className="text-base font-semibold">Subject research</h3>
          </div>
          <p className="text-sm text-muted-foreground">
            We read the matching Wikipedia articles so names and dates are correct, with a web
            fallback when nothing fits. This is used only to fix the notes, never to pad them. The
            brief is deleted after your PDF is made.
          </p>
          <Button onClick={runResearch} disabled={researching} type="button" className="gap-2">
            {researching ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Search className="size-4" aria-hidden />}
            {researching ? "Researching…" : researchDone ? "Research again" : "Research this subject"}
          </Button>
          {facts ? (
            <div className="space-y-2">
              <Label htmlFor="facts">What we found (you can edit)</Label>
              <Textarea
                id="facts"
                value={facts}
                onChange={(e) => setFacts(e.target.value)}
                className="min-h-40 font-mono text-xs"
              />
            </div>
          ) : researchDone ? (
            <p className="text-sm text-muted-foreground">
              No web results were found. The notes will rely on the transcript — you can continue.
            </p>
          ) : null}
          {sources.length ? (
            <div className="space-y-1 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">Sources</p>
              {sources.map((source) => (
                <p key={source.url} className="truncate">
                  {source.title} — {source.url}
                </p>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {step === 3 ? (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Layers className="size-5 text-primary" aria-hidden />
            <h3 className="text-base font-semibold">How should the PDF look?</h3>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {FORMATS.map((format) => (
              <button
                key={format.value}
                type="button"
                onClick={() => setOutputFormat(format.value)}
                className={`rounded-lg border p-3 text-left transition-colors ${
                  outputFormat === format.value ? "border-primary bg-primary/5" : "hover:bg-muted/50"
                }`}
              >
                <span className="block text-sm font-medium">{format.label}</span>
                <span className="block text-xs text-muted-foreground">{format.hint}</span>
              </button>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="depth">Depth</Label>
              <Select value={depth} onValueChange={(value) => setDepth(value as PdfOptions["depth"])}>
                <SelectTrigger id="depth">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cheatsheet">Cheatsheet — 1 page</SelectItem>
                  <SelectItem value="brief">Brief — essentials only</SelectItem>
                  <SelectItem value="standard">Standard — recommended</SelectItem>
                  <SelectItem value="detailed">Deep — thorough</SelectItem>
                  <SelectItem value="exhaustive">Exhaustive — near-transcript</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {outputFormat === "quiz" ? (
              <label className="flex items-center gap-3 rounded-lg border p-3">
                <Checkbox
                  checked={includeAnswerKey}
                  onCheckedChange={(value) => setIncludeAnswerKey(value === true)}
                />
                <span className="text-sm">Include an answer key at the end</span>
              </label>
            ) : null}
          </div>
          <div className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
            <p className="flex items-center gap-1.5 font-medium text-foreground">
              <Sparkles className="size-3.5" aria-hidden /> Tailored for
            </p>
            <p className="mt-1">
              {subject} · {goal}
              {exam ? ` (${exam})` : ""} · {level} · {outputFormat}
            </p>
          </div>
        </div>
      ) : null}

      {error ? <p className="text-sm text-destructive">{error}</p> : null}

      <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-between">
        <Button
          variant="ghost"
          onClick={step === 0 ? onBack : () => setStep((s) => Math.max(0, s - 1))}
          disabled={generating}
          type="button"
          className="gap-2"
        >
          <ArrowLeft className="size-4" aria-hidden />
          {step === 0 ? "Back" : "Previous"}
        </Button>
        {step < STEPS.length - 1 ? (
          <Button onClick={next} type="button" className="gap-2">
            Next
            <ArrowRight className="size-4" aria-hidden />
          </Button>
        ) : (
          <Button onClick={generate} disabled={generating} type="button" className="gap-2">
            {generating ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FileDown className="size-4" aria-hidden />}
            {generating ? "Starting…" : "Generate PDF"}
          </Button>
        )}
      </div>
    </div>
  );
}
