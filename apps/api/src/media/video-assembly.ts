import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { MAX_STUDIO_VIDEO_BYTES, type MediaBinary } from "@cosmora/model-gateway";

export const VIDEO_ASSEMBLY_MAX_CLIPS = 6;
export const VIDEO_ASSEMBLY_TIMEOUT_MS = 60_000;

type ClipLoader = () => Buffer | null;
export type VideoAssembler = (
  clips: readonly ClipLoader[],
  signal: AbortSignal
) => Promise<MediaBinary>;
type Stream = {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  time_base?: string;
  avg_frame_rate?: string;
  sample_rate?: string;
  channels?: number;
  extradata_hash?: string;
};

const run = promisify(execFile);
const protocol = ["-protocol_whitelist", "file,pipe"];
const tools = (ffmpeg: string) => ({
  ffmpeg,
  probe: join(dirname(ffmpeg), process.platform === "win32" ? "ffprobe.exe" : "ffprobe")
});

export async function videoAssembler(
  ffmpeg: string | undefined
): Promise<VideoAssembler | undefined> {
  if (!ffmpeg || !isAbsolute(ffmpeg)) return undefined;
  const binaries = tools(ffmpeg);
  try {
    await Promise.all(
      Object.values(binaries).map(async (path) => {
        if (!(await stat(path)).isFile()) throw Error("VIDEO_ASSEMBLER_UNAVAILABLE");
        await access(path, constants.X_OK);
      })
    );
  } catch {
    return undefined;
  }
  return (clips, signal) => assemble(binaries, clips, signal);
}

// Remuxing may change the timescale and the reported average rate. The
// playback format and presence of an audio track must remain unchanged.
const playbackLayout = (streams: Stream[]) =>
  JSON.stringify(
    streams.map((stream) => [
      stream.codec_type,
      stream.codec_name,
      stream.width,
      stream.height,
      stream.pix_fmt,
      stream.sample_rate,
      stream.channels
    ])
  );

async function assemble(
  binaries: ReturnType<typeof tools>,
  clips: readonly ClipLoader[],
  signal: AbortSignal
): Promise<MediaBinary> {
  if (clips.length < 2 || clips.length > VIDEO_ASSEMBLY_MAX_CLIPS)
    throw Error("VIDEO_ASSEMBLY_LIMIT");
  signal.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), "kosmora-video-assembly-"));
  const invoke = async (path: string, args: string[]) =>
    (
      await run(path, args, {
        cwd: directory,
        env: { LANG: "C" },
        signal,
        killSignal: "SIGKILL",
        timeout: VIDEO_ASSEMBLY_TIMEOUT_MS,
        maxBuffer: 32 * 1024
      })
    ).stdout;
  const inspect = async (file: string) => {
    const details = JSON.parse(
      await invoke(binaries.probe, [
        "-v",
        "error",
        ...protocol,
        "-f",
        "mov",
        "-enable_drefs",
        "0",
        "-show_entries",
        "format=duration:stream=codec_name,codec_type,width,height,pix_fmt,time_base,avg_frame_rate,sample_rate,channels,extradata_hash",
        "-show_data_hash",
        "sha256",
        "-of",
        "json",
        file
      ])
    ) as { streams?: Stream[]; format?: { duration?: string } };
    const streams = details.streams ?? [];
    const video = streams.find((stream) => stream.codec_type === "video");
    const audio = streams.filter((stream) => stream.codec_type === "audio");
    const seconds = Number(details.format?.duration);
    if (
      !video ||
      video.codec_name !== "h264" ||
      video.pix_fmt !== "yuv420p" ||
      !video.width ||
      video.width > 1280 ||
      !video.height ||
      video.height > 1280 ||
      audio.length > 1 ||
      (audio.length === 1 && audio[0]?.codec_name !== "aac") ||
      streams.length !== 1 + audio.length ||
      !Number.isFinite(seconds) ||
      seconds <= 0
    )
      throw Error("VIDEO_CLIPS_INCOMPATIBLE");
    return { seconds, streams };
  };
  try {
    let bytes = 0;
    let duration = 0;
    let signature: string | undefined;
    let playback: string | undefined;
    const entries: string[] = [];
    for (const [index, load] of clips.entries()) {
      signal.throwIfAborted();
      const clip = load();
      if (!clip) throw Error("MEDIA_SOURCE_NOT_FOUND");
      bytes += clip.length;
      if (bytes > MAX_STUDIO_VIDEO_BYTES) throw Error("VIDEO_ASSEMBLY_LIMIT");
      const file = `clip-${index}.mp4`;
      await writeFile(join(directory, file), clip, { flag: "wx", mode: 0o600 });
      const { seconds, streams } = await inspect(file);
      if (seconds > 16) throw Error("VIDEO_ASSEMBLY_LIMIT");
      const layout = JSON.stringify(streams);
      if (signature !== undefined && signature !== layout) throw Error("VIDEO_CLIPS_INCOMPATIBLE");
      signature = layout;
      playback ??= playbackLayout(streams);
      duration += seconds;
      entries.push(`file '${file}'`);
    }
    await writeFile(join(directory, "clips.ffconcat"), entries.join("\n") + "\n", { mode: 0o600 });
    await invoke(binaries.ffmpeg, [
      "-v",
      "error",
      "-xerror",
      "-nostdin",
      ...protocol,
      "-f",
      "concat",
      "-safe",
      "1",
      "-i",
      "clips.ffconcat",
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-map_metadata",
      "-1",
      "-map_chapters",
      "-1",
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      "-fs",
      String(MAX_STUDIO_VIDEO_BYTES),
      "assembled.mp4"
    ]);
    const result = await stat(join(directory, "assembled.mp4"));
    if (result.size >= MAX_STUDIO_VIDEO_BYTES) throw Error("VIDEO_ASSEMBLY_LIMIT");
    const output = await inspect("assembled.mp4");
    if (Math.abs(output.seconds - duration) > 0.3 || playbackLayout(output.streams) !== playback)
      throw Error("VIDEO_CLIPS_INCOMPATIBLE");
    await invoke(binaries.ffmpeg, [
      "-v",
      "error",
      "-xerror",
      "-nostdin",
      ...protocol,
      "-threads",
      "1",
      "-max_alloc",
      "67108864",
      "-max_pixels",
      "1638400",
      "-f",
      "mov",
      "-enable_drefs",
      "0",
      "-i",
      "assembled.mp4",
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-f",
      "null",
      "-"
    ]);
    return {
      bytes: await readFile(join(directory, "assembled.mp4")),
      mime: "video/mp4",
      extension: "mp4"
    };
  } catch (error) {
    signal.throwIfAborted();
    if (
      error instanceof Error &&
      ["VIDEO_CLIPS_INCOMPATIBLE", "VIDEO_ASSEMBLY_LIMIT", "MEDIA_SOURCE_NOT_FOUND"].includes(
        error.message
      )
    )
      throw error;
    throw Error("VIDEO_CLIPS_INCOMPATIBLE", { cause: error });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
