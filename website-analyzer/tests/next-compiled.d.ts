// Next ships its path matcher without types. The headers test uses it to match a rule's `source` the way Next does.
declare module "next/dist/compiled/path-to-regexp" {
  export function pathToRegexp(path: string): RegExp;
}
