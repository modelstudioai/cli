import { describe, expect, test } from "vite-plus/test";
import type { DashScopeTaskResponse } from "bailian-cli-core";
import {
  artifactFormatFromUrl,
  collectTaskArtifactUrls,
  groupTaskArtifactUrls,
  publicTaskArtifactUrls,
  taskArtifactIndexMap,
  taskArtifactSubDir,
  taskVideoUrls,
} from "../src/commands/shared/task-artifacts.ts";

test("collectTaskArtifactUrls gathers video, image, translation, choices and results", () => {
  const artifacts = collectTaskArtifactUrls({
    task_id: "task-1",
    task_status: "SUCCEEDED",
    video_url: "https://cdn.example/out.mp4",
    output_video_url: "https://cdn.example/style.mp4",
    image_url: "https://cdn.example/poster.jpg",
    Data: { TranslatedFileUrl: "https://cdn.example/translated.pdf" },
    choices: [
      {
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: [{ image: "https://cdn.example/choice.png", type: "image" }],
        },
      },
    ],
    results: [{ url: "https://cdn.example/result.webp" }],
  });
  expect(artifacts).toEqual([
    { url: "https://cdn.example/style.mp4", format: "mp4", source: "output_video_url" },
    { url: "https://cdn.example/out.mp4", format: "mp4", source: "video_url" },
    { url: "https://cdn.example/poster.jpg", format: "jpg", source: "image_url" },
    { url: "https://cdn.example/translated.pdf", format: "pdf", source: "translated_file_url" },
    { url: "https://cdn.example/choice.png", format: "png", source: "choice_image" },
    { url: "https://cdn.example/result.webp", format: "webp", source: "result" },
  ]);
});

test("collectTaskArtifactUrls appends HappyShrimp audio URLs after existing sources", () => {
  expect(
    collectTaskArtifactUrls({
      task_id: "task-music",
      task_status: "SUCCEEDED",
      audio_url: "https://cdn.example/song.mp3",
      raw_audio_url: "https://cdn.example/song.wav",
    }),
  ).toEqual([
    { url: "https://cdn.example/song.mp3", format: "mp3", source: "audio_url" },
    { url: "https://cdn.example/song.wav", format: "wav", source: "raw_audio_url" },
  ]);
  expect(
    publicTaskArtifactUrls({
      task_id: "task-music-mixed",
      task_status: "SUCCEEDED",
      video_url: "https://cdn.example/out.mp4",
      audio_url: "https://cdn.example/song.mp3",
      raw_audio_url: "https://cdn.example/song.wav",
    }).map((item) => item.url),
  ).toEqual([
    "https://cdn.example/out.mp4",
    "https://cdn.example/song.mp3",
    "https://cdn.example/song.wav",
  ]);
});

test("collectTaskArtifactUrls keeps repeated URL sources and skips empty values", () => {
  expect(
    collectTaskArtifactUrls({
      task_id: "task-2",
      task_status: "SUCCEEDED",
      video_url: "https://cdn.example/same.mp4",
      results: [{ url: "https://cdn.example/same.mp4" }, { url: "" }],
    }),
  ).toEqual([
    { url: "https://cdn.example/same.mp4", format: "mp4", source: "video_url" },
    { url: "https://cdn.example/same.mp4", format: "mp4", source: "result" },
  ]);
});

test("collectTaskArtifactUrls skips results that have no URL", () => {
  expect(
    collectTaskArtifactUrls({
      task_id: "task-3",
      task_status: "SUCCEEDED",
      video_url: "https://cdn.example/keep.mp4",
      results: [{}, { url: undefined }, { url: "https://cdn.example/ok.png" }],
    } as never),
  ).toEqual([
    { url: "https://cdn.example/keep.mp4", format: "mp4", source: "video_url" },
    { url: "https://cdn.example/ok.png", format: "png", source: "result" },
  ]);
});

test("mixed task public indexes match grouped URLs and video URL mapping", () => {
  const output = {
    task_id: "task-mixed-index",
    task_status: "SUCCEEDED" as const,
    image_url: "https://cdn.example/poster.jpg",
    results: [{ url: "https://cdn.example/clip.mp4" }],
  };
  const groups = groupTaskArtifactUrls(output, false);
  expect(groups.map((group) => ({ index: group.index, url: group.artifact.url }))).toEqual([
    { index: 0, url: "https://cdn.example/poster.jpg" },
    { index: 1, url: "https://cdn.example/clip.mp4" },
  ]);
  expect(publicTaskArtifactUrls(output).map((item) => item.url)).toEqual([
    "https://cdn.example/poster.jpg",
    "https://cdn.example/clip.mp4",
  ]);
  expect(taskVideoUrls(output)).toEqual(["https://cdn.example/clip.mp4"]);
  expect(
    taskVideoUrls({
      task_id: "task-mixed-index",
      task_status: "SUCCEEDED",
      results: [{ url: "https://cdn.example/result.webp" }, { url: "https://cdn.example/ok.png" }],
    }),
  ).toEqual([]);
  expect(
    taskVideoUrls({
      task_id: "task-mixed-results",
      task_status: "SUCCEEDED",
      results: [
        { url: "https://cdn.example/clip.mp4?Signature=signed" },
        { url: "https://cdn.example/poster.jpg" },
        { url: "https://cdn.example/notes.pdf" },
        { url: "https://cdn.example/clip.mp4?Signature=signed" },
        { url: "https://cdn.example/second.webm" },
      ],
    }),
  ).toEqual(["https://cdn.example/clip.mp4?Signature=signed", "https://cdn.example/second.webm"]);
  expect(
    taskVideoUrls({
      task_id: "task-suffixless",
      task_status: "SUCCEEDED",
      video_url: "https://cdn.example/raw-video",
    }),
  ).toEqual(["https://cdn.example/raw-video"]);
  expect(
    taskVideoUrls({
      task_id: "task-suffixless-cover",
      task_status: "SUCCEEDED",
      image_url: "https://cdn.example/cover",
      results: [{ url: "https://cdn.example/cover" }, { url: "https://cdn.example/a.mp4" }],
    }),
  ).toEqual(["https://cdn.example/a.mp4"]);
  expect(
    taskVideoUrls({
      task_id: "task-results-only",
      task_status: "SUCCEEDED",
      results: [{ url: "https://cdn.example/raw-result" }],
    }),
  ).toEqual(["https://cdn.example/raw-result"]);
  const videoIndex = groups.find(
    (group) => group.artifact.url === "https://cdn.example/clip.mp4",
  )?.index;
  expect(videoIndex).toBe(1);
});

test("translation format prefers URL extension, then FileType, then bin", () => {
  expect(
    collectTaskArtifactUrls({
      task_id: "task-pdf-url",
      task_status: "SUCCEEDED",
      Data: { TranslatedFileUrl: "https://cdn.example/translated.pdf", FileType: "docx" },
    })[0]?.format,
  ).toBe("pdf");
  expect(
    collectTaskArtifactUrls({
      task_id: "task-pdf-type",
      task_status: "SUCCEEDED",
      Data: { TranslatedFileUrl: "https://cdn.example/translated", FileType: "pdf" },
    })[0]?.format,
  ).toBe("pdf");
  expect(
    collectTaskArtifactUrls({
      task_id: "task-bin",
      task_status: "SUCCEEDED",
      Data: { TranslatedFileUrl: "https://cdn.example/translated" },
    })[0]?.format,
  ).toBe("bin");
});

test("taskArtifactSubDir keeps music sources in music and other audio in speech", () => {
  expect(taskArtifactSubDir({ format: "mp3", source: "audio_url" })).toBe("music");
  expect(taskArtifactSubDir({ format: "wav", source: "raw_audio_url" })).toBe("music");
  expect(taskArtifactSubDir({ format: "wav" })).toBe("speech");
  expect(taskArtifactSubDir({ format: "mp3" })).toBe("speech");
  expect(taskArtifactSubDir({ format: "pcm" })).toBe("speech");
  expect(taskArtifactSubDir({ format: "mp4" })).toBe("videos");
  expect(taskArtifactSubDir({ format: "png" })).toBe("images");
});

test("artifactFormatFromUrl reads the path extension and ignores query strings", () => {
  expect(artifactFormatFromUrl("https://cdn.example/a/b.PNG?token=1")).toBe("png");
  expect(artifactFormatFromUrl("https://cdn.example/no-ext")).toBe("bin");
  expect(artifactFormatFromUrl("https://cdn.example/no-ext", "jpg")).toBe("jpg");
  expect(artifactFormatFromUrl("https://cdn.example.com")).toBe("bin");
  expect(artifactFormatFromUrl("https://cdn.example.com/")).toBe("bin");
});

test("taskVideoUrls scans image sources once and excludes only matching non-video URLs", () => {
  let reads = 0;
  const content = Array.from({ length: 20 }, (_entry, index) => ({
    get image() {
      reads += 1;
      return `https://cdn.example/cover-${index}`;
    },
    type: "image" as const,
  }));
  const output: DashScopeTaskResponse["output"] = {
    task_id: "task-linear",
    task_status: "SUCCEEDED" as const,
    choices: [{ finish_reason: "stop", message: { role: "assistant", content } }],
    results: [
      { url: "https://cdn.example/cover-0" },
      { url: "https://cdn.example/video?id=1" },
      { url: "https://cdn.example/clip.webm" },
      { url: "https://cdn.example/video?id=1" },
      { url: "https://cdn.example/poster.jpg" },
      { url: "https://cdn.example/second?id=2" },
    ],
  };
  expect(taskVideoUrls(output)).toEqual([
    "https://cdn.example/video?id=1",
    "https://cdn.example/clip.webm",
    "https://cdn.example/second?id=2",
  ]);
  // Each image is read twice during the single traversal.
  expect(reads).toBe(content.length * 2);
  expect(taskArtifactIndexMap(output).get("https://cdn.example/video?id=1")).toBe(20);
});

function succeededOutput(
  output: Omit<DashScopeTaskResponse["output"], "task_id" | "task_status"> & {
    task_id?: string;
  },
): DashScopeTaskResponse["output"] {
  return { task_id: output.task_id ?? "task-meta", task_status: "SUCCEEDED", ...output };
}

function groupedMetadata(output: DashScopeTaskResponse["output"], translationFailed = false) {
  const groups = groupTaskArtifactUrls(output, translationFailed);
  return {
    groups,
    publicArtifacts: publicTaskArtifactUrls(output),
    videoUrls: taskVideoUrls(output),
  };
}

describe("groupTaskArtifactUrls metadata after URL deduplication", () => {
  test.each([
    {
      name: "results and audio_url share song.mp3",
      output: succeededOutput({
        results: [{ url: "https://cdn.example/song.mp3" }],
        audio_url: "https://cdn.example/song.mp3",
      }),
      expected: {
        url: "https://cdn.example/song.mp3",
        source: "audio_url",
        format: "mp3",
        dir: "music",
        video: false,
      },
    },
    {
      name: "results and audio_url share a suffix-less URL",
      output: succeededOutput({
        results: [{ url: "https://cdn.example/audio?id=1" }],
        audio_url: "https://cdn.example/audio?id=1",
      }),
      expected: {
        url: "https://cdn.example/audio?id=1",
        source: "audio_url",
        format: "mp3",
        dir: "music",
        video: false,
      },
    },
    {
      name: "results and raw_audio_url share a suffix-less URL",
      output: succeededOutput({
        results: [{ url: "https://cdn.example/raw-audio?id=1" }],
        raw_audio_url: "https://cdn.example/raw-audio?id=1",
      }),
      expected: {
        url: "https://cdn.example/raw-audio?id=1",
        source: "raw_audio_url",
        format: "wav",
        dir: "music",
        video: false,
      },
    },
  ])("$name keeps music source, default format, and music directory", ({ output, expected }) => {
    const { groups, publicArtifacts, videoUrls } = groupedMetadata(output);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      index: 0,
      failedTranslationOnly: false,
      artifact: { url: expected.url, source: expected.source, format: expected.format },
    });
    expect(taskArtifactSubDir(groups[0]!.artifact)).toBe(expected.dir);
    expect(publicArtifacts).toEqual([{ url: expected.url, format: expected.format }]);
    expect(publicArtifacts[0] !== undefined && "source" in publicArtifacts[0]).toBe(false);
    expect(videoUrls.includes(expected.url)).toBe(expected.video);
  });

  test("results-only song.mp3 stays a speech result, not a music source", () => {
    const output = succeededOutput({
      results: [{ url: "https://cdn.example/song.mp3" }],
    });
    const { groups, publicArtifacts, videoUrls } = groupedMetadata(output);
    expect(groups).toEqual([
      {
        index: 0,
        failedTranslationOnly: false,
        artifact: { url: "https://cdn.example/song.mp3", format: "mp3", source: "result" },
      },
    ]);
    expect(taskArtifactSubDir(groups[0]!.artifact)).toBe("speech");
    expect(publicArtifacts).toEqual([{ url: "https://cdn.example/song.mp3", format: "mp3" }]);
    expect(videoUrls).toEqual([]);
  });

  test("independent cover.jpg and a suffix-less results video keep indexes and mp4", () => {
    const output = succeededOutput({
      image_url: "https://cdn.example/cover.jpg",
      results: [{ url: "https://cdn.example/video?id=1" }],
    });
    const { groups, publicArtifacts, videoUrls } = groupedMetadata(output);
    expect(groups.map((group) => group.index)).toEqual([0, 1]);
    expect(groups[0]?.artifact).toMatchObject({
      url: "https://cdn.example/cover.jpg",
      source: "image_url",
      format: "jpg",
    });
    expect(groups[1]?.artifact).toMatchObject({
      url: "https://cdn.example/video?id=1",
      source: "result",
      format: "mp4",
    });
    expect(taskArtifactSubDir(groups[0]!.artifact)).toBe("images");
    expect(taskArtifactSubDir(groups[1]!.artifact)).toBe("videos");
    expect(publicArtifacts).toEqual([
      { url: "https://cdn.example/cover.jpg", format: "jpg" },
      { url: "https://cdn.example/video?id=1", format: "mp4" },
    ]);
    expect(videoUrls).toEqual(["https://cdn.example/video?id=1"]);
  });

  test("results and image_url share a suffix-less URL keep jpg in images", () => {
    const url = "https://cdn.example/cover";
    const output = succeededOutput({
      image_url: url,
      results: [{ url }],
    });
    const { groups, publicArtifacts, videoUrls } = groupedMetadata(output);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.artifact).toMatchObject({ url, source: "image_url", format: "jpg" });
    expect(taskArtifactSubDir(groups[0]!.artifact)).toBe("images");
    expect(publicArtifacts).toEqual([{ url, format: "jpg" }]);
    expect(videoUrls).toEqual([]);
  });

  test("results and choice image share a suffix-less URL keep png in images", () => {
    const url = "https://cdn.example/choice";
    const output = succeededOutput({
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: [{ image: url, type: "image" }] },
        },
      ],
      results: [{ url }],
    });
    const { groups, publicArtifacts, videoUrls } = groupedMetadata(output);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.artifact).toMatchObject({ url, source: "choice_image", format: "png" });
    expect(taskArtifactSubDir(groups[0]!.artifact)).toBe("images");
    expect(publicArtifacts).toEqual([{ url, format: "png" }]);
    expect(videoUrls).toEqual([]);
  });

  test("successful translation and the same result URL keep FileType pdf", () => {
    const url = "https://cdn.example/translated";
    const output = succeededOutput({
      Success: true,
      Data: { TranslatedFileUrl: url, FileType: "pdf" },
      results: [{ url }],
    });
    const { groups, publicArtifacts, videoUrls } = groupedMetadata(output);
    expect(groups[0]?.artifact).toMatchObject({
      url,
      source: "translated_file_url",
      format: "pdf",
    });
    expect(taskArtifactSubDir(groups[0]!.artifact)).toBe("translations");
    expect(publicArtifacts).toEqual([{ url, format: "pdf" }]);
    expect(videoUrls).toEqual([]);
  });

  test("failed translation and the same result URL keep the independent result source", () => {
    const url = "https://cdn.example/shared-result";
    const output = succeededOutput({
      Success: false,
      Data: { TranslatedFileUrl: url, FileType: "pdf" },
      results: [{ url }],
    });
    const { groups, videoUrls } = groupedMetadata(output, true);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.failedTranslationOnly).toBe(false);
    expect(groups[0]?.artifact).toMatchObject({ url, source: "result" });
    expect(groups[0]?.artifact.format).toBeUndefined();
    expect(videoUrls).toEqual([]);
  });

  test("a failed-translation-only URL keeps its index for later artifacts", () => {
    const output = succeededOutput({
      Success: false,
      Data: { TranslatedFileUrl: "https://cdn.example/translated.pdf" },
      results: [{ url: "https://cdn.example/extra.png" }],
    });
    const groups = groupTaskArtifactUrls(output, true);
    expect(
      groups.map((group) => ({ index: group.index, failed: group.failedTranslationOnly })),
    ).toEqual([
      { index: 0, failed: true },
      { index: 1, failed: false },
    ]);
    expect(groups[1]?.artifact.url).toBe("https://cdn.example/extra.png");
  });

  test("output_video_url stays ahead of video_url when both share one URL", () => {
    const url = "https://cdn.example/same.mp4";
    const output = succeededOutput({ output_video_url: url, video_url: url });
    const { groups } = groupedMetadata(output);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.artifact).toMatchObject({ url, source: "output_video_url", format: "mp4" });
  });

  test("audio_url wins over raw_audio_url when both share one suffix-less URL", () => {
    const url = "https://cdn.example/shared-audio";
    const output = succeededOutput({ audio_url: url, raw_audio_url: url });
    const { groups, publicArtifacts } = groupedMetadata(output);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.artifact).toMatchObject({ url, source: "audio_url", format: "mp3" });
    expect(publicArtifacts).toEqual([{ url, format: "mp3" }]);
  });

  test("mixed video, image, and result indexes stay stable when a later music URL repeats", () => {
    const shared = "https://cdn.example/song.mp3";
    const output = succeededOutput({
      video_url: "https://cdn.example/clip.mp4",
      image_url: "https://cdn.example/poster.jpg",
      results: [{ url: "https://cdn.example/other.webp" }, { url: shared }],
      audio_url: shared,
    });
    const groups = groupTaskArtifactUrls(output, false);
    expect(groups.map((group) => ({ index: group.index, url: group.artifact.url }))).toEqual([
      { index: 0, url: "https://cdn.example/clip.mp4" },
      { index: 1, url: "https://cdn.example/poster.jpg" },
      { index: 2, url: "https://cdn.example/other.webp" },
      { index: 3, url: shared },
    ]);
    expect(groups[3]?.artifact).toMatchObject({ source: "audio_url", format: "mp3" });
    expect(taskArtifactSubDir(groups[3]!.artifact)).toBe("music");
  });

  test("signed URLs that differ only by query stay as two groups", () => {
    const output = succeededOutput({
      results: [
        { url: "https://cdn.example/clip.mp4?Signature=one" },
        { url: "https://cdn.example/clip.mp4?Signature=two" },
      ],
    });
    const groups = groupTaskArtifactUrls(output, false);
    expect(groups.map((group) => group.artifact.url)).toEqual([
      "https://cdn.example/clip.mp4?Signature=one",
      "https://cdn.example/clip.mp4?Signature=two",
    ]);
  });

  test.each(["webm", "mov", "mkv"])(
    "known video extension %s is not rewritten to mp4",
    (format) => {
      const url = `https://cdn.example/clip.${format}`;
      const output = succeededOutput({ results: [{ url }] });
      const { groups, publicArtifacts } = groupedMetadata(output);
      expect(groups[0]?.artifact.format).toBe(format);
      expect(publicArtifacts).toEqual([{ url, format }]);
      expect(taskArtifactSubDir(groups[0]!.artifact)).toBe("videos");
    },
  );

  test("groupTaskArtifactUrls scans result URLs linearly with the video set", () => {
    let resultReads = 0;
    const results = Array.from({ length: 16 }, (_entry, itemIndex) => ({
      get url() {
        resultReads += 1;
        return itemIndex % 2 === 0
          ? `https://cdn.example/video-${itemIndex}`
          : `https://cdn.example/image-${itemIndex}.png`;
      },
    }));
    const output = succeededOutput({ results });
    const groups = groupTaskArtifactUrls(output, false);
    expect(groups).toHaveLength(results.length);
    expect(groups[0]?.artifact.format).toBe("mp4");
    // collectTaskArtifactUrls reads each URL for the occurrence and format; the snapshot video set reads it once more.
    expect(resultReads).toBe(results.length * 3);
  });
});
