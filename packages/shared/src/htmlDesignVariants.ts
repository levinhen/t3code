/**
 * Options for one HTML design are files beside it with a letter in the name: `pricing.a.html` and
 * `pricing.b.html` are variants of `pricing.html`, which holds the one the user picks.
 */
export interface HtmlDesignVariant {
  /** The page's path, whether or not the file exists yet. */
  readonly page: string;
  /** Upper case, as shown. */
  readonly letter: string;
}

const VARIANT_PATH = /^(.*[^\\/])\.([a-z])(\.html?)$/i;

export function htmlDesignVariant(path: string): HtmlDesignVariant | null {
  const match = VARIANT_PATH.exec(path);
  return match === null
    ? null
    : { page: `${match[1]}${match[3]}`, letter: (match[2] ?? "").toUpperCase() };
}

/** The variants among `paths` of the page that `path` is, or is a variant of, by letter. */
export function htmlDesignVariantsOf(
  path: string,
  paths: ReadonlyArray<string>,
): ReadonlyArray<HtmlDesignVariant & { readonly path: string }> {
  const page = htmlDesignVariant(path)?.page ?? path;
  return paths
    .flatMap((candidate) => {
      const variant = htmlDesignVariant(candidate);
      return variant?.page === page ? [{ ...variant, path: candidate }] : [];
    })
    .sort((left, right) => left.letter.localeCompare(right.letter));
}
