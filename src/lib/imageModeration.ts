import { DetectModerationLabelsCommand, RekognitionClient } from "@aws-sdk/client-rekognition";
import { env } from "../config/env";
import { getObjectBytes } from "./s3";

// Automated check of chat photos with AWS Rekognition's moderation labels,
// run on the uploaded object before the photo is delivered. The image bytes
// are sent directly (not an S3Object reference) because storage may be
// Cloudflare R2, which Rekognition can't read from. Its own AWS keys
// (REKOGNITION_*); the IAM user needs rekognition:DetectModerationLabels.
// Not configured in local dev and tests, where the check is skipped.

const client =
  env.REKOGNITION_ACCESS_KEY_ID && env.REKOGNITION_SECRET_ACCESS_KEY && env.REKOGNITION_REGION
    ? new RekognitionClient({
        region: env.REKOGNITION_REGION,
        credentials: { accessKeyId: env.REKOGNITION_ACCESS_KEY_ID, secretAccessKey: env.REKOGNITION_SECRET_ACCESS_KEY },
      })
    : undefined;

// Top-level Rekognition categories (both label taxonomy versions) that are
// never allowed in chat: 18+ content is prohibited on this platform, and so
// is violent or hateful imagery. Swimwear, alcohol and similar are allowed.
const BLOCKED_CATEGORIES = new Set(["Explicit Nudity", "Explicit", "Violence", "Graphic Violence", "Visually Disturbing", "Hate Symbols"]);
const MIN_CONFIDENCE = 80;

export type ImageCheck = { checked: false } | { checked: true; allowed: boolean; labels: string[] };

// Throws if the image can't be read or Rekognition can't be reached — the
// caller refuses the photo rather than delivering it unchecked. Callers cap
// the upload at 5 MB, which is also Rekognition's limit for inline bytes.
export async function checkChatImage(key: string): Promise<ImageCheck> {
  if (!client) return { checked: false };
  const bytes = await getObjectBytes(key);
  const result = await client.send(
    new DetectModerationLabelsCommand({
      Image: { Bytes: bytes },
      MinConfidence: MIN_CONFIDENCE,
    }),
  );
  const labels = (result.ModerationLabels ?? []).filter(
    (l) => BLOCKED_CATEGORIES.has(l.Name ?? "") || BLOCKED_CATEGORIES.has(l.ParentName ?? ""),
  );
  return { checked: true, allowed: labels.length === 0, labels: labels.map((l) => l.Name ?? "") };
}
