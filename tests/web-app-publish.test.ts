// The feed must reach installed clients even if the optional web app fails.
// Read the jobs Actions receives: comments, indentation and step names don't count.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

interface Step {
  id?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, string>;
  "continue-on-error"?: boolean;
}
interface Job extends Step {
  needs: string[];
  steps: Step[];
}
function workflow(name: string) {
  const file = new URL(`../.github/workflows/${name}.yml`, import.meta.url);
  return parse(readFileSync(file, "utf8")) as { on: unknown; jobs: Record<string, Job> };
}

const web = workflow("web-app");
const build = web.jobs.build.steps;
const releaseGate = "${{ !cancelled() && needs.version.outputs.unreleased == 'true' }}";

it("allows a caller to omit the release tag", () => {
  expect(web.on).toMatchObject({ workflow_call: { inputs: { tag: { type: "string", required: false, default: "" } } } });
});

it("rejects non-release refs before fetching the requested tag", () => {
  const checkout = build.find(step => step.run?.includes('git checkout "$tag"'))!;
  expect(checkout).toMatchObject({ env: { INPUT_TAG: "${{ inputs.tag }}" } });
  const script = checkout.run!;
  const guard = script.match(/if \[\[ ! "\$tag" =~ (\S+) \]\]; then\s[^]*?exit 1\s+fi/);
  expect(guard).not.toBeNull();
  expect(guard!.index).toBeLessThan(script.indexOf("git fetch"));
  const pattern = new RegExp(guard![1]);
  expect(pattern.test("label-lab-v0.1.132")).toBe(true);
  for (const bad of ["main", "v0.1.132", "label-lab-v1.2", "label-lab-v1x2x3", "label-lab-v1.2.3-rc", "refs/tags/label-lab-v1.2.3"]) {
    expect(pattern.test(bad), bad).toBe(false);
  }
});

it("installs and builds the checked-out version before uploading its Pages bundle", () => {
  const checkout = build.findIndex(step => step.run?.includes('git checkout "$tag"'));
  const install = build.findIndex(step => step.run === "npm ci");
  const bundle = build.findIndex(step => step.run === "npm run build -- --base=/art-files/app/");
  const upload = build.findIndex(step => step.uses?.startsWith("actions/upload-artifact@"));
  expect(checkout).toBeGreaterThanOrEqual(0);
  expect(install).toBeGreaterThan(checkout);
  expect(bundle).toBeGreaterThan(install);
  expect(upload).toBeGreaterThan(bundle);
  expect(build[upload].with).toMatchObject({ name: "web-app", path: "dist", "if-no-files-found": "error" });
});

describe.each(["release", "update-feed"])("%s", name => {
  const jobs = workflow(name).jobs;
  const webApp = jobs["web-app"];
  const feed = jobs["publish-update-feed"];

  it("builds the matching version through the shared web workflow", () => {
    expect(webApp.uses).toBe("./.github/workflows/web-app.yml");
    if (name === "release") {
      expect(webApp.needs).toEqual(expect.arrayContaining(["version", "release"]));
      expect(webApp.if).toBe(releaseGate);
    } else {
      expect(webApp.with?.tag).toBe("${{ inputs.tag }}");
    }
  });

  it("allows feed publication after a failed web build without deploying a partial app", () => {
    expect(feed.needs).toContain("web-app");
    expect(feed.if).toBe(name === "release" ? releaseGate : "${{ !cancelled() }}");
    const steps = feed.steps;
    const download = steps.findIndex(step => step.uses?.startsWith("actions/download-artifact@") && step.with?.name === "web-app");
    expect(download).toBeGreaterThanOrEqual(0);
    expect(steps[download]).toMatchObject({ id: expect.any(String), "continue-on-error": true, with: { path: "site/app" } });
    const cleanup = steps.findIndex(step => step.run === "rm -rf site/app");
    expect(cleanup).toBeGreaterThan(download);
    expect(steps[cleanup].if).toBe(`steps.${steps[download].id}.outcome == 'failure'`);
    const upload = steps.findIndex(step => step.uses?.startsWith("actions/upload-pages-artifact@"));
    expect(upload).toBeGreaterThan(cleanup);
    expect(steps[upload].with?.path).toMatch(/^\.?\/?site\/?$/);
  });
});
