import { describe, expect, it } from "vitest";

import { httpsUrl, ribbonLabel, sourceHostName, sourceLabel } from "./source-link.js";

describe("the source link's labels (alpha A31)", () => {
  it.each([
    ["https://github.com/you/repo", "GitHub"],
    ["https://www.github.com/you/repo", "GitHub"],
    ["https://gitlab.com/you/repo", "GitLab"],
    ["https://codeberg.org/you/repo", "Codeberg"],
    ["https://git.example.org/you/repo", null],
    ["https://github.com.example.org/you/repo", null],
    ["https://notgithub.com/you/repo", null],
    ["not a url", null],
  ])("%s is hosted on %s", (url, host) => {
    expect(sourceHostName(url)).toBe(host);
  });

  it("names the host only when it is a well-known one", () => {
    expect(sourceLabel("https://github.com/you/repo")).toBe("Source code on GitHub");
    expect(ribbonLabel("https://github.com/you/repo")).toBe("Fork me on GitHub");
    expect(sourceLabel("https://git.example.org/you/repo")).toBe("Source code");
    expect(ribbonLabel("https://git.example.org/you/repo")).toBe("Fork me");
  });
});

describe("httpsUrl", () => {
  it("passes an https URL and drops anything else", () => {
    expect(httpsUrl("https://github.com/you/repo")).toBe("https://github.com/you/repo");
    expect(httpsUrl(undefined)).toBeUndefined();
    expect(httpsUrl("javascript:alert(1)")).toBeUndefined();
    expect(httpsUrl("http://example.org/x")).toBeUndefined();
    expect(httpsUrl("/relative")).toBeUndefined();
  });
});
