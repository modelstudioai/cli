import { expect, test } from "vite-plus/test";
import {
  artifactFormatFromUrl,
  collectTaskArtifactUrls,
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

test("artifactFormatFromUrl reads the path extension and ignores query strings", () => {
  expect(artifactFormatFromUrl("https://cdn.example/a/b.PNG?token=1")).toBe("png");
  expect(artifactFormatFromUrl("https://cdn.example/no-ext")).toBe("bin");
  expect(artifactFormatFromUrl("https://cdn.example/no-ext", "jpg")).toBe("jpg");
  expect(artifactFormatFromUrl("https://cdn.example.com")).toBe("bin");
  expect(artifactFormatFromUrl("https://cdn.example.com/")).toBe("bin");
});
