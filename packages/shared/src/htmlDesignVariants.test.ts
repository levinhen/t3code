import { describe, expect, it } from "vite-plus/test";

import { htmlDesignVariant, htmlDesignVariantsOf } from "./htmlDesignVariants.ts";

describe("htmlDesignVariant", () => {
  it.each([
    ["design/pricing.a.html", { page: "design/pricing.html", letter: "A" }],
    ["pricing.B.htm", { page: "pricing.htm", letter: "B" }],
    ["v1.2/home.page.c.html", { page: "v1.2/home.page.html", letter: "C" }],
  ])("reads %s as a variant", (path, variant) => {
    expect(htmlDesignVariant(path)).toEqual(variant);
  });

  it.each([
    "pricing.html",
    "pricing.min.html",
    "design/.a.html",
    "pricing.a.css",
    "pricing.1.html",
  ])("leaves %s alone", (path) => {
    expect(htmlDesignVariant(path)).toBeNull();
  });
});

describe("htmlDesignVariantsOf", () => {
  const paths = ["d/pricing.b.html", "d/pricing.html", "d/pricing.a.html", "d/home.a.html", "d/x"];

  it("finds a page's variants from the page and from each variant, in letter order", () => {
    for (const path of ["d/pricing.html", "d/pricing.b.html"]) {
      expect(htmlDesignVariantsOf(path, paths).map((variant) => variant.path)).toEqual([
        "d/pricing.a.html",
        "d/pricing.b.html",
      ]);
    }
  });
});
