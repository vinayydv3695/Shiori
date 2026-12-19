import { expect, it } from "vitest";
import { canSkipBrowseFailure, needsCfVerification } from "@/components/online/browseFailure";

it("does not mistake ordinary failures for a verification prompt", () => {
  expect(needsCfVerification("Browse popular timed out after 45s")).toBe(false);
  expect(needsCfVerification("Failed to parse the source's response")).toBe(false);
  expect(needsCfVerification("ManhwaRead browse requires verification.")).toBe(true);
});

it("continues after row-local failures only", () => {
  expect(canSkipBrowseFailure("Failed to parse the source's response")).toBe(true);
  expect(canSkipBrowseFailure("The requested content was not found on this source.")).toBe(true);
  for (const message of ["Cloudflare challenge", "429", "network failure", "timeout", "Access denied"]) {
    expect(canSkipBrowseFailure(message)).toBe(false);
  }
});
