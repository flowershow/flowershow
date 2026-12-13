declare module 'linkify-it' {
  namespace LinkifyIt {
    export interface Match {
      schema: string;
      index: number;
      lastIndex: number;
      raw: string;
      text: string;
      url: string;
    }

    export interface Options {
      fuzzyLink?: boolean;
      fuzzyEmail?: boolean;
      fuzzyIP?: boolean;
    }

    export interface Rule {
      validate:
        | RegExp
        | ((text: string, pos: number, self: LinkifyIt) => number | boolean);
      normalize?: (match: Match, self: LinkifyIt) => void;
    }
  }

  interface LinkifyIt {
    add(schema: string, definition: LinkifyIt.Rule | string | null): this;
    set(options: LinkifyIt.Options): this;
    test(text: string): boolean;
    match(text: string): LinkifyIt.Match[] | null;
    normalize(match: LinkifyIt.Match): void;
  }

  interface LinkifyItConstructor {
    new (
      schemas?:
        | LinkifyIt.Options
        | Record<string, LinkifyIt.Rule | string | null>,
      options?: LinkifyIt.Options,
    ): LinkifyIt;
    (
      schemas?:
        | LinkifyIt.Options
        | Record<string, LinkifyIt.Rule | string | null>,
      options?: LinkifyIt.Options,
    ): LinkifyIt;
  }

  const LinkifyIt: LinkifyItConstructor;
  export = LinkifyIt;
}
