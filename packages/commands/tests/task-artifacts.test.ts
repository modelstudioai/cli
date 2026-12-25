import { expect, test } from "vite-plus/test";
import {
  artifactFormatFromUrl,
  collectTaskArtifactUrls,
  groupTaskArtifactUrls,
  publicTaskArtifactUrls,
} from "../src/commands/shared/task-artifacts.ts";
import { taskVideoUrls } from "../src/commands/video/model-defaults.ts";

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

test("artifactFormatFromUrl reads the path extension and ignores query strings", () => {
  expect(artifactFormatFromUrl("https://cdn.example/a/b.PNG?token=1")).toBe("png");
  expect(artifactFormatFromUrl("https://cdn.example/no-ext")).toBe("bin");
  expect(artifactFormatFromUrl("https://cdn.example/no-ext", "jpg")).toBe("jpg");
  expect(artifactFormatFromUrl("https://cdn.example.com")).toBe("bin");
  expect(artifactFormatFromUrl("https://cdn.example.com/")).toBe("bin");
});
