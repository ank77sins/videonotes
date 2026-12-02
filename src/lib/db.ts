import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import type { JobRecord } from "./types";

const DATA_DIR = path.join(process.cwd(), "data");
export const PDF_DIR = path.join(DATA_DIR, "pdfs");
export const FRAME_DIR = path.join(DATA_DIR, "frames");

for (const dir of [DATA_DIR, PDF_DIR, FRAME_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

type DB = Database.Database;

const globalForDb = globalThis as unknown as { __ytpdfDb?: DB };

const STALE_AFTER_MS = 30 * 60 * 1000;

function createDb(): DB {
  const db = new Database(path.join(DATA_DIR, "app.db"));
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      video_id TEXT,
      title TEXT,
      channel TEXT,
      thumbnail TEXT,
      duration INTEGER,
      status TEXT NOT NULL DEFAULT 'queued',
      step TEXT,
      progress INTEGER NOT NULL DEFAULT 0,
      message TEXT,
      options TEXT,
      error TEXT,
      pdf_path TEXT,
      slides_count INTEGER NOT NULL DEFAULT 0,
      provider TEXT,
      segments TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);
    CREATE TABLE IF NOT EXISTS transcript_cache (
      video_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS study_briefs (
      job_id TEXT PRIMARY KEY,
      video_id TEXT,
      brief TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  try {
    db.exec(`ALTER TABLE jobs ADD COLUMN segments TEXT`);
  } catch {
    // column already exists
  }
  const staleCutoff = Date.now() - STALE_AFTER_MS;
  db.prepare(
    `UPDATE jobs
        SET status = 'error',
            step = 'Interrupted',
            error = COALESCE(error, 'The app was closed or restarted while this job was running. Please generate it again.'),
            updated_at = ?
      WHERE status IN ('queued', 'running') AND updated_at < ?`,
  ).run(Date.now(), staleCutoff);
  sweepOldFrames();
  try {
    db.prepare(`DELETE FROM study_briefs WHERE created_at < ?`).run(Date.now() - STUDY_BRIEF_TTL_MS);
  } catch {
    // table may not exist yet during first boot
  }
  return db;
}

const STUDY_BRIEF_TTL_MS = 24 * 60 * 60 * 1000;

/** Removes briefs left behind by interrupted jobs. Safe to call any time. */
export function sweepStudyBriefs(maxAgeMs = STUDY_BRIEF_TTL_MS): void {
  try {
    db.prepare(`DELETE FROM study_briefs WHERE created_at < ?`).run(Date.now() - maxAgeMs);
  } catch {
    // table may not exist yet
  }
}

function sweepOldFrames(): void {
  const cutoff = Date.now() - 60 * 60 * 1000;
  try {
    for (const entry of fs.readdirSync(FRAME_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(FRAME_DIR, entry.name);
      try {
        if (fs.statSync(full).mtimeMs < cutoff) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      } catch {
        // ignore individual failures
      }
    }
  } catch {
    // frames dir may not exist yet
  }
}

export const db: DB = globalForDb.__ytpdfDb ?? createDb();
if (process.env.NODE_ENV !== "production") globalForDb.__ytpdfDb = db;

const insertStmt = db.prepare(`
  INSERT INTO jobs (id, url, video_id, title, channel, thumbnail, duration, status, step, progress, message, options, error, pdf_path, slides_count, provider, segments, created_at, updated_at)
  VALUES (@id, @url, @video_id, @title, @channel, @thumbnail, @duration, @status, @step, @progress, @message, @options, @error, @pdf_path, @slides_count, @provider, @segments, @created_at, @updated_at)
`);

export function insertJob(job: JobRecord): void {
  insertStmt.run({
    id: job.id,
    url: job.url,
    video_id: job.videoId,
    title: job.title,
    channel: job.channel,
    thumbnail: job.thumbnail,
    duration: job.duration,
    status: job.status,
    step: job.step,
    progress: job.progress,
    message: job.message,
    options: job.options,
    error: job.error,
    pdf_path: job.pdfPath,
    slides_count: job.slidesCount,
    provider: job.provider,
    segments: job.segments,
    created_at: job.createdAt,
    updated_at: job.updatedAt,
  });
}

const updateStmt = db.prepare(`
  UPDATE jobs SET
    status = COALESCE(@status, status),
    step = COALESCE(@step, step),
    progress = COALESCE(@progress, progress),
    message = @message,
    error = @error,
    pdf_path = COALESCE(@pdf_path, pdf_path),
    slides_count = COALESCE(@slides_count, slides_count),
    title = COALESCE(@title, title),
    channel = COALESCE(@channel, channel),
    thumbnail = COALESCE(@thumbnail, thumbnail),
    duration = COALESCE(@duration, duration),
    updated_at = @updated_at
  WHERE id = @id
`);

export function updateJob(
  id: string,
  patch: Partial<
    Pick<
      JobRecord,
      | "status"
      | "step"
      | "progress"
      | "message"
      | "error"
      | "pdfPath"
      | "slidesCount"
      | "title"
      | "channel"
      | "thumbnail"
      | "duration"
    >
  >,
): void {
  updateStmt.run({
    id,
    status: patch.status ?? null,
    step: patch.step ?? null,
    progress: patch.progress ?? null,
    message: patch.message ?? null,
    error: patch.error ?? null,
    pdf_path: patch.pdfPath ?? null,
    slides_count: patch.slidesCount ?? null,
    title: patch.title ?? null,
    channel: patch.channel ?? null,
    thumbnail: patch.thumbnail ?? null,
    duration: patch.duration ?? null,
    updated_at: Date.now(),
  });
}

export function getJobRow(id: string): JobRecord | undefined {
  const row = db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return undefined;
  return {
    id: row.id as string,
    url: row.url as string,
    videoId: (row.video_id as string) ?? null,
    title: (row.title as string) ?? null,
    channel: (row.channel as string) ?? null,
    thumbnail: (row.thumbnail as string) ?? null,
    duration: (row.duration as number) ?? null,
    status: row.status as JobRecord["status"],
    step: (row.step as string) ?? null,
    progress: (row.progress as number) ?? 0,
    message: (row.message as string) ?? null,
    options: (row.options as string) ?? null,
    error: (row.error as string) ?? null,
    pdfPath: (row.pdf_path as string) ?? null,
    slidesCount: (row.slides_count as number) ?? 0,
    provider: (row.provider as string) ?? null,
    segments: (row.segments as string) ?? null,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  };
}

export function listJobs(limit = 50): JobRecord[] {
  const rows = db
    .prepare(`SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?`)
    .all(limit) as Record<string, unknown>[];
  return rows.map((row) => ({
    id: row.id as string,
    url: row.url as string,
    videoId: (row.video_id as string) ?? null,
    title: (row.title as string) ?? null,
    channel: (row.channel as string) ?? null,
    thumbnail: (row.thumbnail as string) ?? null,
    duration: (row.duration as number) ?? null,
    status: row.status as JobRecord["status"],
    step: (row.step as string) ?? null,
    progress: (row.progress as number) ?? 0,
    message: (row.message as string) ?? null,
    options: (row.options as string) ?? null,
    error: (row.error as string) ?? null,
    pdfPath: (row.pdf_path as string) ?? null,
    slidesCount: (row.slides_count as number) ?? 0,
    provider: (row.provider as string) ?? null,
    segments: (row.segments as string) ?? null,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
  }));
}

export function deleteJobRow(id: string): void {
  db.prepare(`DELETE FROM jobs WHERE id = ?`).run(id);
}

const TRANSCRIPT_TTL_MS = 24 * 60 * 60 * 1000;

export function getCachedTranscript<T>(videoId: string, maxAgeMs = TRANSCRIPT_TTL_MS): T | null {
  try {
    const row = db
      .prepare(`SELECT payload, created_at FROM transcript_cache WHERE video_id = ?`)
      .get(videoId) as { payload: string; created_at: number } | undefined;
    if (!row) return null;
    if (Date.now() - row.created_at > maxAgeMs) {
      db.prepare(`DELETE FROM transcript_cache WHERE video_id = ?`).run(videoId);
      return null;
    }
    return JSON.parse(row.payload) as T;
  } catch {
    return null;
  }
}

export function saveCachedTranscript(videoId: string, payload: unknown): void {
  try {
    db.prepare(
      `INSERT INTO transcript_cache (video_id, payload, created_at) VALUES (?, ?, ?)
       ON CONFLICT(video_id) DO UPDATE SET payload = excluded.payload, created_at = excluded.created_at`,
    ).run(videoId, JSON.stringify(payload), Date.now());
  } catch {
    // cache is best-effort
  }
}

export function clearTranscriptCache(): void {
  db.prepare(`DELETE FROM transcript_cache`).run();
}

export function saveStudyBrief(jobId: string, videoId: string | null, brief: unknown): void {
  try {
    db.prepare(
      `INSERT INTO study_briefs (job_id, video_id, brief, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET brief = excluded.brief, video_id = excluded.video_id`,
    ).run(jobId, videoId, JSON.stringify(brief), Date.now());
  } catch {
    // brief persistence is best-effort; generation still proceeds
  }
}

export function getStudyBrief<T>(jobId: string): T | null {
  try {
    const row = db.prepare(`SELECT brief FROM study_briefs WHERE job_id = ?`).get(jobId) as
      | { brief: string }
      | undefined;
    return row ? (JSON.parse(row.brief) as T) : null;
  } catch {
    return null;
  }
}

export function deleteStudyBrief(jobId: string): void {
  try {
    db.prepare(`DELETE FROM study_briefs WHERE job_id = ?`).run(jobId);
  } catch {
    // ignore
  }
}
