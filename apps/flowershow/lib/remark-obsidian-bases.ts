import {
  isEnvFile,
  normalizeFrontmatterTags,
  tagMatches,
} from '@flowershow/core';
import { Blob, Prisma } from '@prisma/client';
import type { Code, Root } from 'mdast';
import type { MdxJsxAttribute, MdxJsxFlowElement } from 'mdast-util-mdx-jsx';
import type { Plugin } from 'unified';
import { visit } from 'unist-util-visit';
import * as yaml from 'yaml';
import { PageMetadata } from '@/server/api/types';
import prisma from '@/server/db';
import { BinaryExpressionNode, ExprNode } from './bases-expr';
import { parseExpression } from './bases-parse';

interface Options {
  siteId: string;
  siteHostname: string;
  rootDir?: string;
}

/**
 * Remark plugin to transform code blocks with language "base"
 * to support Obsidian Bases queries.
 *
 * This plugin:
 * - Finds code nodes with lang="base"
 * - Extracts the YAML query from the code content
 * - Executes the query against the database
 * - Replaces the code block with an HTML node containing the query result
 */
const remarkObsidianBases: Plugin<[Options], Root> = (options) => {
  const { siteId, siteHostname, rootDir } = options;

  return async (tree) => {
    const nodesToTransform: Array<{
      node: Code;
      index: number;
      parent: any;
    }> = [];

    // First pass: collect all code nodes with lang="base"
    visit(tree, 'code', (node: Code, index, parent) => {
      if (node.lang === 'base' && parent && typeof index === 'number') {
        nodesToTransform.push({
          node,
          index,
          parent,
        });
      }
    });

    // Second pass: transform all collected nodes
    for (const { node, index, parent } of nodesToTransform) {
      try {
        // Execute the query
        const resultNode = await resolveBaseQuery(
          node.value,
          siteId,
          siteHostname,
          rootDir,
        );

        parent.children[index] = resultNode;
      } catch (error) {
        console.error('Error processing base query:', error);

        // On error, replace with an error message
        const errorNode = {
          type: 'html',
          value: `<div class="obsidian-base-error">Error processing base query: ${error instanceof Error ? error.message : 'Unknown error'}</div>`,
        };

        parent.children[index] = errorNode;
      }
    }
  };
};

// Recursive filter type: can be a string or an object with and/or/not
type FilterValue = string | FilterObject;

type FilterKey = 'and' | 'or' | 'not';

type FilterObject = {
  [K in FilterKey]?: FilterValue[];
};

interface BaseViewShared {
  type: string;
  name: string;
  order?: string[];
  sort?: Array<{
    property: string;
    direction: 'ASC' | 'DESC';
  }>;
  filters?: FilterValue;
  [key: string]: any;
}

export interface BaseCardsView extends BaseViewShared {
  cardSize?: number;
  image?: string;
  imageFit?: 'contain' | 'cover' | 'fill' | 'none' | 'scale-down';
  imageAspectRatio?: number;
}

export interface BaseTableView extends BaseViewShared {
  rowHeight?: 'short' | 'medium' | 'tall' | 'extra';
  summaries?: Record<string, string>; // property -> summary function name
}

export interface BaseListView extends BaseViewShared {}

export type BaseView = BaseTableView | BaseCardsView | BaseListView;

interface BaseQuery {
  filters?: FilterValue;
  formulas?: Record<string, string>;
  properties?: Record<string, { displayName?: string; [key: string]: any }>;
  views: Array<BaseView>;
}

/**
 * Resolve base queries by executing them against the database
 *
 * @param query - The YAML query string
 * @param siteId - Site ID to filter results
 * @param siteHostname - Optional site hostname for URL generation
 * @param rootDir - Optional root directory for adjusting folder/path filters
 * @returns A promise that resolves to formatted HTML results
 */
async function resolveBaseQuery(
  query: string,
  siteId: string,
  siteHostname: string,
  rootDir?: string,
): Promise<any> {
  try {
    // Parse the YAML query
    const parsedQuery = yaml.parse(query) as BaseQuery;

    // Execute the query separately for each view
    const viewResults = await Promise.all(
      parsedQuery.views.map((view) =>
        executeBaseQueryForView(parsedQuery, siteId, view, rootDir),
      ),
    );

    // Return a views node with separate data for each view
    return await createViewsNode(
      viewResults,
      parsedQuery.views,
      siteHostname,
      parsedQuery.properties,
      siteId,
    );
  } catch (error) {
    console.error('Failed to execute base query:', error);
    throw new Error(
      `Failed to execute base query: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
  }
}

/**
 * Executes the Base query against the database for a specific view
 */
async function executeBaseQueryForView(
  parsedQuery: BaseQuery,
  siteId: string,
  view: BaseView,
  rootDir?: string,
): Promise<any[]> {
  // Combine global filters with view-specific filters
  const globalFilters = parsedQuery.filters;
  const viewFilters = view?.filters;
  let combinedFilters: FilterValue | undefined;

  if (!globalFilters && !viewFilters) {
    combinedFilters = undefined;
  } else if (!globalFilters) {
    combinedFilters = viewFilters;
  } else if (!viewFilters) {
    combinedFilters = globalFilters;
  } else {
    combinedFilters = {
      and: [globalFilters, viewFilters],
    };
  }

  const formulas = parsedQuery.formulas;

  // Empty filters ⇒ the whole vault (every file for the site). This matches the
  // official Bases default: "a base includes every file in the vault." Only run
  // the filter strategy when filters are actually present.
  let whereClause: Prisma.BlobWhereInput = {};
  let postFilter: ((row: any) => boolean) | undefined;
  if (combinedFilters) {
    ({ where: whereClause, postFilter } = buildFilterStrategy(
      combinedFilters,
      rootDir,
      formulas,
    ));
  }

  const finalWhere: Prisma.BlobWhereInput = { AND: [whereClause, { siteId }] };

  // Build orderBy clause for file.name only (Prisma limitation with JSON fields)
  const orderBy: Prisma.BlobOrderByWithRelationInput[] = [];
  const metadataSort: Array<{ property: string; direction: 'asc' | 'desc' }> =
    [];

  // Handle new sort format
  if (view.sort && view.sort.length > 0) {
    for (const sortItem of view.sort) {
      const direction = sortItem.direction.toLowerCase() as 'asc' | 'desc';

      if (sortItem.property === 'file.name') {
        orderBy.push({ path: direction });
      } else {
        // Store metadata sorts for in-memory sorting
        metadataSort.push({ property: sortItem.property, direction });
      }
    }
  }
  // Fallback to legacy order format
  else if (view.order && view.order.length > 0) {
    for (const col of view.order) {
      if (col === 'file.name') {
        orderBy.push({ path: 'asc' });
      } else {
        // Store metadata sorts for in-memory sorting
        metadataSort.push({ property: col, direction: 'asc' });
      }
    }
  }

  // Execute the query
  const found = await prisma.blob.findMany({
    where: finalWhere,
    orderBy: orderBy.length > 0 ? orderBy : undefined,
    select: {
      path: true,
      metadata: true,
      appPath: true,
      size: true,
      createdAt: true,
      updatedAt: true,
      // Outgoing links (this file → others): backs file.links and file.hasLink()
      outgoingLinks: {
        select: { targetPath: true, targetBlob: { select: { path: true } } },
      },
      // Incoming links (others → this file): backs file.backlinks
      incomingLinks: {
        select: { sourceBlob: { select: { path: true } } },
      },
      // Unified tag set (frontmatter + inline body #tags): backs file.tags and
      // file.hasTag(). Reading the Tag table — not just frontmatter metadata —
      // is what finally lets inline tags resolve in Bases. See ADR-0012.
      tags: {
        select: { tag: true },
      },
    },
  });
  let results = found.filter((blob) => !isEnvFile(blob.path));

  // Compute formula values for each row if formulas are defined
  // This MUST happen before post-filtering so formulas can be used in filters
  if (formulas && Object.keys(formulas).length > 0) {
    results = results.map((row) => {
      const computedFormulas: Record<string, any> = {};

      // Compute all formulas for this row
      for (const [formulaName, expression] of Object.entries(formulas)) {
        try {
          const ast = parseExpression(expression);
          const value = evalExpr(ast, row, rootDir, formulas);
          computedFormulas[formulaName] = value;
        } catch (error) {
          console.error(`Error computing formula ${formulaName}:`, error);
          computedFormulas[formulaName] = null;
        }
      }

      // Add computed formulas to metadata
      return {
        ...row,
        metadata: {
          ...(row.metadata as any),
          __formulas: computedFormulas,
        },
      };
    });
  }

  // Apply JS filters if needed (this is where arithmetic, functions, etc. can live later)
  // This happens AFTER formulas are computed so they can be used in filters
  if (postFilter) {
    results = results.filter((row) =>
      postFilter({
        path: row.path,
        appPath: row.appPath,
        metadata: row.metadata as any,
        // Pass file-level fields through so file.* filters (mtime/ctime/size/
        // tags/links/backlinks/hasTag/hasLink) resolve in the JS post-filter,
        // not just in the formula path.
        size: (row as any).size,
        createdAt: (row as any).createdAt,
        updatedAt: (row as any).updatedAt,
        outgoingLinks: (row as any).outgoingLinks,
        incomingLinks: (row as any).incomingLinks,
        tags: (row as any).tags,
      }),
    );
  }

  // Apply metadata sorting in memory if needed
  if (metadataSort.length > 0) {
    results = results.sort((a, b) => {
      for (const sort of metadataSort) {
        let aValue: any;
        let bValue: any;

        // Check if this is a formula property
        if (sort.property.startsWith('formula.')) {
          const formulaName = sort.property.substring(8); // Remove "formula." prefix
          aValue = (a.metadata as any)?.__formulas?.[formulaName];
          bValue = (b.metadata as any)?.__formulas?.[formulaName];
        } else {
          aValue = (a.metadata as any)?.[sort.property];
          bValue = (b.metadata as any)?.[sort.property];
        }

        // Handle null/undefined values
        if (aValue == null && bValue == null) continue;
        if (aValue == null) return sort.direction === 'asc' ? 1 : -1;
        if (bValue == null) return sort.direction === 'asc' ? -1 : 1;

        // Convert to numbers if both are numeric
        const aNum = Number(aValue);
        const bNum = Number(bValue);
        const bothNumeric = !isNaN(aNum) && !isNaN(bNum);

        let comparison = 0;
        if (bothNumeric) {
          comparison = aNum - bNum;
        } else {
          // String comparison
          comparison = String(aValue).localeCompare(String(bValue));
        }

        if (comparison !== 0) {
          return sort.direction === 'asc' ? comparison : -comparison;
        }
      }
      return 0;
    });
  }

  return results;
}

/**
 * Computes formula properties for a single row with dependency resolution.
 * Formulas can reference note properties, file properties, and other formulas.
 * Detects and prevents circular dependencies.
 */
export function getComputedProperty(
  row: any,
  formulaName: string,
  formulas?: Record<string, string>,
  rootDir?: string,
): any {
  if (!formulas) {
    throw new Error(`Formula not found: ${name}`);
  }
  // Get formula expression
  const expression = Object.hasOwn(formulas, formulaName)
    ? formulas[formulaName]
    : undefined;
  if (!expression) {
    throw new Error(`Formula not found: ${name}`);
  }

  // Parse the formula expression
  const ast = parseExpression(expression);

  // Evaluate using the existing evalExpr function
  const value = evalExpr(ast, row, rootDir, formulas);

  return value;
}

/**
 * Recursively builds a filter strategy from nested Obsidian Bases filters.
 * Returns both a Prisma where clause for database filtering and an optional
 * post-filter function for JavaScript-based filtering of complex expressions.
 */
export function buildFilterStrategy(
  filter: FilterValue,
  rootDir?: string,
  formulas?: Record<string, string>,
): {
  where: Prisma.BlobWhereInput;
  postFilter?: (row: any) => boolean;
} {
  if (typeof filter === 'string') {
    const ast = parseExpression(filter);
    const where = compileExpressionToPrisma(ast, rootDir);

    if (where) {
      return { where };
    }

    const postFilter = (row: Blob) => {
      try {
        const value = evalExpr(ast, row, rootDir, formulas);
        return !!value;
      } catch {
        return false;
      }
    };

    return {
      where: {},
      postFilter,
    };
  }

  // object: and/or/not recursively
  // object: and/or/not recursively
  const filterObj = filter as FilterObject;

  const andWheres: Prisma.BlobWhereInput[] = [];
  const orWheres: Prisma.BlobWhereInput[] = [];
  const notWheres: Prisma.BlobWhereInput[] = [];

  const andPredicates: Array<(row: any) => boolean> = [];
  const orPredicates: Array<(row: any) => boolean> = [];
  const notPredicates: Array<(row: any) => boolean> = [];

  const handleChildren = (
    children: FilterValue[] | undefined,
    targetWheres: Prisma.BlobWhereInput[],
    targetPredicates: Array<(row: any) => boolean>,
    negatePostFilter = false,
  ) => {
    if (!children) return;

    for (const child of children) {
      const { where, postFilter } = buildFilterStrategy(
        child,
        rootDir,
        formulas,
      );

      if (Object.keys(where).length > 0) {
        targetWheres.push(where);
      }

      if (postFilter) {
        if (negatePostFilter) {
          targetPredicates.push((row) => !postFilter(row));
        } else {
          targetPredicates.push(postFilter);
        }
      }
    }
  };

  // Fill groups
  handleChildren(filterObj.and, andWheres, andPredicates);
  handleChildren(filterObj.or, orWheres, orPredicates);
  handleChildren(filterObj.not, notWheres, notPredicates, true);

  // Build Prisma where
  const where: Prisma.BlobWhereInput = {};

  if (andWheres.length > 0) {
    // Prisma accepts AND: WhereInput | WhereInput[]
    where.AND = andWheres;
  }

  if (orWheres.length > 0) {
    where.OR = orWheres;
  }

  if (notWheres.length > 0) {
    where.NOT = notWheres;
  }

  // Build JS postFilter if needed
  let postFilter: ((row: any) => boolean) | undefined;

  if (andPredicates.length || orPredicates.length || notPredicates.length) {
    postFilter = (row) => {
      // AND group: all must be true
      if (andPredicates.length && !andPredicates.every((fn) => fn(row))) {
        return false;
      }

      // OR group: if present, at least one must be true
      if (orPredicates.length && !orPredicates.some((fn) => fn(row))) {
        return false;
      }

      // NOT group: all must (already negated) be true
      if (notPredicates.length && !notPredicates.every((fn) => fn(row))) {
        return false;
      }

      return true;
    };
  }

  return { where, postFilter };
}

/**
 * Compiles an expression AST node into a Prisma where clause for database queries.
 * Handles binary comparisons, folder checks, and property existence checks.
 * Returns null if the expression is too complex for Prisma and needs JS post-filtering.
 */
function compileExpressionToPrisma(
  node: ExprNode,
  rootDir?: string,
): Prisma.BlobWhereInput | null {
  // 1) Binary comparison on simple property
  if (
    node.type === 'BinaryExpression' &&
    ['==', '!=', '>', '<', '>=', '<='].includes(node.operator)
  ) {
    // left must be property
    const propertyInfo = resolveProperty(node.left);
    if (!propertyInfo) return null;

    // TODO value can be literal or math or function
    const literal =
      node.right.type === 'Literal' ? node.right.value : undefined;
    if (literal === undefined) return null;

    const prismaWhere = buildPrismaComparison(
      propertyInfo,
      node.operator,
      literal,
      rootDir,
    );
    // If buildPrismaComparison returns null, it means this needs JS post-filter
    if (prismaWhere === null) return null;

    return prismaWhere;
  }

  // 2) file.inFolder("Something")
  if (
    node.type === 'CallExpression' &&
    isMember(node.callee, 'file', 'inFolder') &&
    node.args.length === 1 &&
    node.args[0]!.type === 'Literal' &&
    typeof node.args[0]!.value === 'string'
  ) {
    let folder = node.args[0]!.value;

    // Strip rootDir prefix if it exists
    // This handles cases where the site has a rootDir set (e.g., "Public")
    // and files are indexed without that prefix in the database
    if (rootDir && folder.startsWith(rootDir)) {
      // Remove the rootDir prefix, handling both "Public/Something" and "Public"
      folder = folder.slice(rootDir.length);
      // Remove leading slash if present after stripping
      if (folder.startsWith('/')) {
        folder = folder.slice(1);
      }
    }

    // Strip leading slash — DB paths are stored without one
    if (folder.startsWith('/')) {
      folder = folder.slice(1);
    }

    // Empty folder means match all files (e.g. inFolder("") or inFolder("/"))
    if (folder === '' || folder === '/') {
      return {};
    }

    return {
      path: {
        startsWith: folder.endsWith('/') ? folder : folder + '/',
      },
    };
  }

  // 3) file.hasProperty("propertyName")
  if (
    node.type === 'CallExpression' &&
    isMember(node.callee, 'file', 'hasProperty') &&
    node.args.length === 1 &&
    node.args[0]!.type === 'Literal' &&
    typeof node.args[0]!.value === 'string'
  ) {
    const propertyName = node.args[0]!.value;
    // Check if the property exists in metadata JSON column
    // Using path_exists which checks if a JSON path exists
    return {
      metadata: {
        path: [propertyName],
        not: Prisma.JsonNull,
      },
    };
  }

  // 4) file.ext == "md" pattern is covered by #1 + resolveProperty mapping

  // anything else → too complex for Prisma
  return null;
}

type PropertyInfo =
  | { kind: 'file'; name: string; computed?: boolean } // path, extension, folder, name...
  | { kind: 'note'; name: string }; // note frontmatter field

/**
 * Resolves an expression node to field information, determining if it's a note or file property,
 * the property to use, and whether it's a computed value.
 */
function resolveProperty(node: ExprNode): PropertyInfo | null {
  // price  -> metadata.price
  if (node.type === 'Identifier') {
    return { kind: 'note', name: node.name };
  }

  if (node.type === 'MemberExpression') {
    const obj = node.object;
    const prop = node.property;

    if (obj.type === 'Identifier' && obj.name === 'note') {
      return { kind: 'note', name: prop };
    }

    if (obj.type === 'Identifier' && obj.name === 'formula') {
      // formula.propertyName -> formulas can't be used in WHERE clauses (not in DB)
      // They can only be used in post-filters and sorting
      // Return null to force post-filter evaluation
      return null;
    }

    if (obj.type === 'Identifier' && obj.name === 'file') {
      switch (prop) {
        case 'ext':
          return { kind: 'file', name: 'extension' };
        case 'path':
          return { kind: 'file', name: 'path' };
        case 'size':
          return { kind: 'file', name: 'size' };
        case 'folder':
          // folder is computed from path, so we'll handle it in post-filter
          // but we can still support it for startsWith queries
          return { kind: 'file', name: 'folder', computed: true };
        case 'name':
          // name is computed from path, so we'll handle it in post-filter
          return { kind: 'file', name: 'name', computed: true };
      }
    }
  }

  return null;
}

/**
 * Builds a Prisma where clause for a comparison operation on a specific field.
 * Handles scalar fields, JSON fields, and computed fields differently.
 * Returns null for computed fields that require JS post-filtering.
 */
function buildPrismaComparison(
  property: PropertyInfo,
  op: BinaryExpressionNode['operator'],
  value: unknown,
  rootDir?: string,
): Prisma.BlobWhereInput | null {
  if (property.kind === 'file') {
    if (property.computed) {
      // Computed fields like file.folder or file.name need to be handled in post-filter
      // We can't efficiently query them in Prisma since they're derived from path
      // Return null to indicate this should be handled in JS post-filter
      return null;
    }

    // For file.path comparisons, adjust the value if rootDir is set
    // This handles cases where the site has a rootDir (e.g., "Public")
    // and files are indexed without that prefix in the database
    let adjustedValue = value;
    if (property.name === 'path' && rootDir && typeof value === 'string') {
      // Strip rootDir prefix if it exists in the comparison value
      if (value.startsWith(rootDir)) {
        adjustedValue = value.slice(rootDir.length);
        // Remove leading slash if present after stripping
        if (
          typeof adjustedValue === 'string' &&
          adjustedValue.startsWith('/')
        ) {
          adjustedValue = adjustedValue.slice(1);
        }
      }
    }

    const cond: any = {};
    switch (op) {
      case '==':
        cond[property.name] = adjustedValue;
        break;
      case '!=':
        cond[property.name] = { not: adjustedValue };
        break;
      case '>':
        cond[property.name] = { gt: adjustedValue };
        break;
      case '<':
        cond[property.name] = { lt: adjustedValue };
        break;
      case '>=':
        cond[property.name] = { gte: adjustedValue };
        break;
      case '<=':
        cond[property.name] = { lte: adjustedValue };
        break;
    }
    return cond;
  }

  if (property.kind === 'note') {
    const jsonValue = value as Prisma.InputJsonValue;
    const base: any = { path: [property.name] };

    switch (op) {
      case '==':
        base.equals = jsonValue;
        break;
      case '!=':
        // NOT is separate
        return {
          NOT: {
            metadata: { path: [property.name], equals: jsonValue },
          },
        };
      case '>':
        base.gt = jsonValue;
        break;
      case '<':
        base.lt = jsonValue;
        break;
      case '>=':
        base.gte = jsonValue;
        break;
      case '<=':
        base.lte = jsonValue;
        break;
    }

    return { metadata: base };
  }

  return {};
}

/**
 * Checks if an expression node is a member access expression matching a specific object and property.
 * Used to identify patterns like `file.inFolder` or `file.hasProperty`.
 */
function isMember(node: ExprNode, objName: string, prop: string): boolean {
  return (
    node.type === 'MemberExpression' &&
    node.object.type === 'Identifier' &&
    node.object.name === objName &&
    node.property === prop
  );
}

interface Duration {
  __duration: true;
  years: number;
  months: number;
  weeks: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

// Maps every unit spelling to a Duration field. Case-sensitive: `M` = month,
// `m` = minute (matching Obsidian / Moment).
const DURATION_UNITS: Record<string, keyof Omit<Duration, '__duration'>> = {
  y: 'years',
  year: 'years',
  years: 'years',
  M: 'months',
  month: 'months',
  months: 'months',
  w: 'weeks',
  week: 'weeks',
  weeks: 'weeks',
  d: 'days',
  day: 'days',
  days: 'days',
  h: 'hours',
  hour: 'hours',
  hours: 'hours',
  m: 'minutes',
  minute: 'minutes',
  minutes: 'minutes',
  s: 'seconds',
  second: 'seconds',
  seconds: 'seconds',
};

function isDuration(v: unknown): v is Duration {
  return typeof v === 'object' && v !== null && (v as any).__duration === true;
}

/**
 * Parses a duration string such as "1M", "2 weeks", or a compound "1y2M3d"
 * into a Duration. Returns null if the string contains no recognizable
 * unit tokens (so callers can fall back to normal `+`/`-` behavior).
 */
function parseDuration(input: string): Duration | null {
  const dur: Duration = {
    __duration: true,
    years: 0,
    months: 0,
    weeks: 0,
    days: 0,
    hours: 0,
    minutes: 0,
    seconds: 0,
  };
  const re = /(-?\d+)\s*([A-Za-z]+)/g;
  let match: RegExpExecArray | null;
  let found = false;
  while ((match = re.exec(input)) !== null) {
    const amount = parseInt(match[1]!, 10);
    const field = DURATION_UNITS[match[2]!];
    if (!field) return null; // unknown unit ⇒ not a duration
    dur[field] += amount;
    found = true;
  }
  // Ensure the whole string was unit tokens (no stray leftovers like "$5").
  if (!found || input.replace(re, '').trim() !== '') return null;
  return found ? dur : null;
}

/** Applies a Duration to a Date (calendar-aware for months/years). */
function addDurationToDate(date: Date, dur: Duration, sign: 1 | -1): Date {
  const d = new Date(date.getTime());
  d.setFullYear(d.getFullYear() + sign * dur.years);
  d.setMonth(d.getMonth() + sign * dur.months);
  d.setDate(d.getDate() + sign * (dur.weeks * 7 + dur.days));
  d.setHours(d.getHours() + sign * dur.hours);
  d.setMinutes(d.getMinutes() + sign * dur.minutes);
  d.setSeconds(d.getSeconds() + sign * dur.seconds);
  return d;
}

/**
 * Attempts Date +/- Duration arithmetic. `other` may be a Duration object or a
 * string literal that parses as one (e.g. `date + "1M"`). Addition is
 * commutative (duration + date). Returns undefined when this isn't a
 * date/duration operation, so the caller falls back to normal `+`/`-`.
 */
function tryDateDuration(l: any, r: any, sign: 1 | -1): Date | undefined {
  const asDuration = (v: any): Duration | null =>
    isDuration(v) ? v : typeof v === 'string' ? parseDuration(v) : null;

  if (l instanceof Date) {
    const dur = asDuration(r);
    if (dur) return addDurationToDate(l, dur, sign);
  }
  // duration + date (addition only)
  if (sign === 1 && r instanceof Date) {
    const dur = asDuration(l);
    if (dur) return addDurationToDate(r, dur, 1);
  }
  return undefined;
}

// Global functions that are shared across all evaluations
// These are computed once and reused for all rows
const GLOBAL_FUNCTIONS: Record<string, (...args: any[]) => any> = {
  today: () => new Date(new Date().toDateString()),
  now: () => new Date(),
  number: (x: any) => Number(x),
  escapeHTML: (html: string) => {
    if (typeof html !== 'string') return String(html);
    return html
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  },
  date: (dateString: string) => {
    // Parse date string in format YYYY-MM-DD HH:mm:ss
    // Also support YYYY-MM-DD format
    const parsed = new Date(dateString);
    if (isNaN(parsed.getTime())) {
      throw new Error(`Invalid date string: ${dateString}`);
    }
    return parsed;
  },
  duration: (value: any) => {
    if (isDuration(value)) return value;
    if (typeof value === 'string') return parseDuration(value);
    return null;
  },
  html: (htmlString: string) => {
    // Return a special object that marks this as raw HTML
    // This can be recognized when rendering the output
    return { __html: htmlString, __type: 'html' };
  },
  min: (...values: number[]) => {
    if (values.length === 0) return undefined;
    return Math.min(...values);
  },
  max: (...values: number[]) => {
    if (values.length === 0) return undefined;
    return Math.max(...values);
  },
  list: (element: any) => {
    // If already a list/array, return it unmodified
    if (Array.isArray(element)) return element;
    // Otherwise wrap in an array
    return [element];
  },
  icon: (name: string) => {
    // Return a special object that marks this as an icon
    // The icon name should match a Lucide icon
    return { __icon: name, __type: 'icon' };
  },
  image: (path: string | any) => {
    // Return a special object that marks this as an image
    // Can accept a path string, file object, or URL
    const imagePath =
      typeof path === 'string' ? path : path?.path || String(path);
    return { __image: imagePath, __type: 'image' };
  },
  if: (condition: any, trueResult: any, falseResult?: any) => {
    // Return trueResult if condition is truthy, otherwise falseResult (default null)
    return condition
      ? trueResult
      : falseResult !== undefined
        ? falseResult
        : null;
  },
};

/**
 * Normalizes a link target (either an outgoing target or a hasLink() argument)
 * to a comparable key: strips wikilink brackets, a trailing file extension, and
 * reduces to the basename so `hasLink("Target")` matches a link to
 * `folder/Target.md`.
 */
function normalizeLinkTarget(value: unknown): string {
  let s = String(value ?? '').trim();
  // Strip surrounding [[ ]] and any #heading / |alias
  s = s.replace(/^\[\[/, '').replace(/\]\]$/, '');
  s = s.split('#')[0]!.split('|')[0]!;
  // Basename
  const base = s.split('/').pop() ?? s;
  // Strip a trailing extension
  const dot = base.lastIndexOf('.');
  return (dot > 0 ? base.slice(0, dot) : base).trim();
}

/**
 * Computes file properties from a row. Returns data values for property access
 * (path/name/ext/folder/basename/size/mtime/ctime/tags/links/backlinks) and
 * bound functions for file methods (hasTag/hasLink).
 */
function getFileProperty(row: any, property: string, rootDir?: string): any {
  let path = row.path;

  // Add rootDir prefix back if it was stripped during indexing
  if (rootDir && !path.startsWith(rootDir)) {
    path = rootDir + (path.startsWith('/') ? '' : '/') + path;
  }

  const segments = path.split('/');
  const fileNameWithExt = segments[segments.length - 1] || '';

  // Extract extension (everything after the last dot)
  const lastDotIndex = fileNameWithExt.lastIndexOf('.');
  const fileName =
    lastDotIndex !== -1
      ? fileNameWithExt.substring(0, lastDotIndex)
      : fileNameWithExt;
  const ext =
    lastDotIndex !== -1
      ? fileNameWithExt.substring(lastDotIndex + 1)
      : undefined;

  // Prefer the unified Tag table (frontmatter + inline body #tags). Fall back to
  // frontmatter-only normalization if a row was fetched without the relation.
  const fileTags = (): string[] =>
    Array.isArray(row.tags)
      ? (row.tags as { tag: string }[]).map((t) => t.tag)
      : normalizeFrontmatterTags(
          (row.metadata as any)?.tags ?? (row.metadata as any)?.tag,
        );
  const outgoingTargets = () =>
    ((row.outgoingLinks as any[]) ?? []).map(
      (l) => l?.targetBlob?.path ?? l?.targetPath,
    );

  switch (property) {
    case 'path':
      return path;
    case 'ext': {
      return ext;
    }
    case 'name':
      return fileName;
    case 'basename':
      return fileNameWithExt;
    case 'folder': {
      let folder = segments.slice(0, -1).join('/');
      // Strip rootDir prefix from folder to match how filters are written
      if (rootDir && folder.startsWith(rootDir)) {
        folder = folder.slice(rootDir.length);
        if (folder.startsWith('/')) {
          folder = folder.slice(1);
        }
      }
      return folder;
    }
    case 'size':
      return row.size;
    // mtime/ctime map to the Blob record's DB timestamps — the only per-file
    // time data Flowershow stores (not filesystem or git times).
    case 'mtime':
      return row.updatedAt ? new Date(row.updatedAt) : undefined;
    case 'ctime':
      return row.createdAt ? new Date(row.createdAt) : undefined;
    case 'tags':
      return fileTags();
    case 'links':
      return outgoingTargets().filter((p: any) => p != null);
    case 'backlinks':
      return ((row.incomingLinks as any[]) ?? [])
        .map((l) => l?.sourceBlob?.path)
        .filter((p: any) => p != null);
    // Methods
    case 'hasTag':
      return (...values: unknown[]) => {
        const tags = fileTags();
        return values.some((v) => tagMatches(tags, String(v)));
      };
    case 'hasLink':
      return (target: unknown) => {
        const key = normalizeLinkTarget(target);
        return outgoingTargets().some(
          (t: any) => normalizeLinkTarget(t) === key,
        );
      };
    default:
      return undefined;
  }
}

/**
 * The `file` and `formula` objects, which compute each property on read. Their
 * getters answer only for known names, so any name is safe to read from them.
 */
const lazyObjects = new WeakSet<object>();

function lazyObject(get: (property: string) => unknown): object {
  const obj = new Proxy({}, { get: (_target, prop) => get(String(prop)) });
  lazyObjects.add(obj);
  return obj;
}

/**
 * Resolves member access on objects, handling special cases for dates and other types.
 *
 * Expressions come from page authors and run on our server, so this must only
 * return the helpers listed here or the object's own data. An inherited member
 * such as `constructor` leads to `Function`, which runs arbitrary code.
 */
function resolveMemberAccess(obj: any, property: string): any {
  // Handle date properties and methods
  if (obj instanceof Date) {
    switch (property) {
      case 'year':
        return obj.getFullYear();
      case 'month':
        return obj.getMonth() + 1; // JavaScript months are 0-indexed
      case 'day':
        return obj.getDate();
      case 'hour':
        return obj.getHours();
      case 'minute':
        return obj.getMinutes();
      case 'second':
        return obj.getSeconds();
      case 'millisecond':
        return obj.getMilliseconds();
      case 'date':
        return () => {
          const newDate = new Date(obj);
          newDate.setHours(0, 0, 0, 0);
          return newDate;
        };
      case 'format':
        return (formatString: string) => {
          // Basic Moment.js-style format implementation
          const pad = (n: number, width: number = 2) =>
            String(n).padStart(width, '0');
          return formatString
            .replace(/YYYY/g, String(obj.getFullYear()))
            .replace(/YY/g, String(obj.getFullYear()).slice(-2))
            .replace(/MM/g, pad(obj.getMonth() + 1))
            .replace(/M/g, String(obj.getMonth() + 1))
            .replace(/DD/g, pad(obj.getDate()))
            .replace(/D/g, String(obj.getDate()))
            .replace(/HH/g, pad(obj.getHours()))
            .replace(/H/g, String(obj.getHours()))
            .replace(/mm/g, pad(obj.getMinutes()))
            .replace(/m/g, String(obj.getMinutes()))
            .replace(/ss/g, pad(obj.getSeconds()))
            .replace(/s/g, String(obj.getSeconds()))
            .replace(/SSS/g, pad(obj.getMilliseconds(), 3));
        };
      case 'time':
        return () => {
          const pad = (n: number) => String(n).padStart(2, '0');
          return `${pad(obj.getHours())}:${pad(obj.getMinutes())}:${pad(obj.getSeconds())}`;
        };
      case 'relative':
        return () => {
          const now = new Date();
          const diffMs = now.getTime() - obj.getTime();
          const diffSec = Math.floor(Math.abs(diffMs) / 1000);
          const diffMin = Math.floor(diffSec / 60);
          const diffHour = Math.floor(diffMin / 60);
          const diffDay = Math.floor(diffHour / 24);
          const diffWeek = Math.floor(diffDay / 7);
          const diffMonth = Math.floor(diffDay / 30);
          const diffYear = Math.floor(diffDay / 365);

          const isPast = diffMs > 0;
          const suffix = isPast ? ' ago' : ' from now';

          if (diffYear > 0)
            return `${diffYear} year${diffYear > 1 ? 's' : ''}${suffix}`;
          if (diffMonth > 0)
            return `${diffMonth} month${diffMonth > 1 ? 's' : ''}${suffix}`;
          if (diffWeek > 0)
            return `${diffWeek} week${diffWeek > 1 ? 's' : ''}${suffix}`;
          if (diffDay > 0)
            return `${diffDay} day${diffDay > 1 ? 's' : ''}${suffix}`;
          if (diffHour > 0)
            return `${diffHour} hour${diffHour > 1 ? 's' : ''}${suffix}`;
          if (diffMin > 0)
            return `${diffMin} minute${diffMin > 1 ? 's' : ''}${suffix}`;
          return 'just now';
        };
      case 'isEmpty':
        return () => false; // Dates are never empty
    }
  }

  // Handle string properties and methods
  if (typeof obj === 'string') {
    switch (property) {
      case 'length':
        return obj.length;
      case 'contains':
        return (value: string) => obj.includes(value);
      case 'containsAll':
        return (...values: string[]) => values.every((v) => obj.includes(v));
      case 'containsAny':
        return (...values: string[]) => values.some((v) => obj.includes(v));
      case 'endsWith':
        return (query: string) => obj.endsWith(query);
      case 'isEmpty':
        return () => obj.length === 0;
      case 'lower':
        return () => obj.toLowerCase();
      case 'replace':
        return (pattern: string | RegExp, replacement: string) => {
          if (typeof pattern === 'string') {
            // Replace all occurrences for string patterns
            return obj.split(pattern).join(replacement);
          }
          // For RegExp, use native replace
          return obj.replace(pattern, replacement);
        };
      case 'repeat':
        return (count: number) => obj.repeat(count);
      case 'reverse':
        return () => obj.split('').reverse().join('');
      case 'slice':
        return (start: number, end?: number) => obj.slice(start, end);
      case 'split':
        return (separator: string | RegExp, n?: number) => {
          const parts = obj.split(separator);
          return n !== undefined ? parts.slice(0, n) : parts;
        };
      case 'startsWith':
        return (query: string) => obj.startsWith(query);
      case 'title':
        return () =>
          obj
            .split(' ')
            .map(
              (word) =>
                word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
            )
            .join(' ');
      case 'trim':
        return () => obj.trim();
    }
  }

  // Handle number methods
  if (typeof obj === 'number') {
    switch (property) {
      case 'abs':
        return () => Math.abs(obj);
      case 'ceil':
        return () => Math.ceil(obj);
      case 'floor':
        return () => Math.floor(obj);
      case 'isEmpty':
        return () => false; // Numbers are never empty (even 0 is not empty)
      case 'round':
        return (digits?: number) => {
          if (digits === undefined) {
            return Math.round(obj);
          }
          const multiplier = Math.pow(10, digits);
          return Math.round(obj * multiplier) / multiplier;
        };
      case 'toFixed':
        return (precision: number) => obj.toFixed(precision);
    }
  }

  // Handle array/list properties and methods
  if (Array.isArray(obj)) {
    switch (property) {
      case 'length':
        return obj.length;
      case 'contains':
        return (value: any) => obj.includes(value);
      case 'containsAll':
        return (...values: any[]) => values.every((v) => obj.includes(v));
      case 'containsAny':
        return (...values: any[]) => values.some((v) => obj.includes(v));
      case 'filter':
        return (expression: any) => {
          // The expression should be evaluated with 'value' and 'index' variables
          // For now, we'll support simple boolean expressions
          // This is a simplified implementation - full support would require
          // parsing and evaluating the expression with proper context
          if (typeof expression === 'function') {
            return obj.filter(expression);
          }
          // If expression is already evaluated to boolean, filter by it
          return obj.filter(() => expression);
        };
      case 'flat':
        return () => obj.flat();
      case 'isEmpty':
        return () => obj.length === 0;
      case 'join':
        return (separator: string) => obj.join(separator);
      case 'map':
        return (expression: any) => {
          // Similar to filter, this would need proper expression evaluation
          // For now, support function callbacks
          if (typeof expression === 'function') {
            return obj.map(expression);
          }
          // If expression is a value, return array of that value
          return obj.map(() => expression);
        };
      case 'reduce':
        return (expression: any, initialValue: any) => {
          // This would need proper expression evaluation with acc, value, index
          // For now, support function callbacks
          if (typeof expression === 'function') {
            return obj.reduce(expression, initialValue);
          }
          return initialValue;
        };
      case 'reverse':
        return () => [...obj].reverse(); // Create copy to avoid mutating original
      case 'slice':
        return (start: number, end?: number) => obj.slice(start, end);
      case 'sort':
        return () =>
          [...obj].sort((a, b) => {
            // Sort numbers numerically, strings alphabetically
            if (typeof a === 'number' && typeof b === 'number') {
              return a - b;
            }
            return String(a).localeCompare(String(b));
          });
      case 'unique':
        return () => [...new Set(obj)];
    }
  }

  // Handle RegExp methods
  if (obj instanceof RegExp) {
    switch (property) {
      case 'matches':
        return (value: string) => obj.test(value);
    }
  }

  // Handle object methods (for plain objects)
  if (
    obj !== null &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    !(obj instanceof Date) &&
    !(obj instanceof RegExp)
  ) {
    switch (property) {
      case 'isEmpty':
        return () => Object.keys(obj).length === 0;
      case 'keys':
        return () => Object.keys(obj);
      case 'values':
        return () => Object.values(obj);
    }
  }

  // Handle generic methods
  if (property === 'isTruthy') {
    return () => !!obj;
  }
  if (property === 'toString') {
    return () => obj.toString();
  }

  // Own data only, never inherited members (see above)
  if (obj === null || obj === undefined) return undefined;
  return lazyObjects.has(obj) || Object.hasOwn(obj, property)
    ? obj[property]
    : undefined;
}

/**
 * Evaluates an expression AST node with lazy property access.
 * Properties are only computed when actually needed during evaluation.
 * Handles literals, identifiers, member access, unary/binary/logical operations, and function calls.
 */
function evalExpr(
  node: ExprNode,
  row: any,
  rootDir?: string,
  formulas?: Record<string, string>,
): any {
  switch (node.type) {
    case 'Literal':
      return node.value;

    case 'Identifier':
      if (node.name === 'file') {
        return lazyObject((prop) => getFileProperty(row, prop, rootDir));
      }
      if (node.name === 'formula') {
        return lazyObject((formulaName) =>
          getComputedProperty(row, formulaName, formulas, rootDir),
        );
      }
      if (node.name === 'note') {
        return row.metadata as PageMetadata;
      }
      if (Object.hasOwn(GLOBAL_FUNCTIONS, node.name)) {
        return GLOBAL_FUNCTIONS[node.name];
      }
      return Object.hasOwn(row.metadata, node.name)
        ? row.metadata[node.name]
        : undefined;

    case 'MemberExpression': {
      const obj = evalExpr(node.object, row, rootDir, formulas);
      return resolveMemberAccess(obj, node.property);
    }

    case 'UnaryExpression': {
      const v = evalExpr(node.argument, row, rootDir, formulas);
      if (node.operator === '!') return !v;
      if (node.operator === '-') return -Number(v);
      throw new Error('Unsupported unary operator');
    }

    case 'BinaryExpression': {
      const l = evalExpr(node.left, row, rootDir, formulas);
      const r = evalExpr(node.right, row, rootDir, formulas);

      switch (node.operator) {
        case '==':
          return l == r;
        case '!=':
          return l != r;
        case '>':
          return l > r;
        case '<':
          return l < r;
        case '>=':
          return l >= r;
        case '<=':
          return l <= r;
        case '+': {
          const d = tryDateDuration(l, r, 1);
          return d !== undefined ? d : l + r;
        }
        case '-': {
          const d = tryDateDuration(l, r, -1);
          return d !== undefined ? d : l - r;
        }
        case '*':
          return l * r;
        case '/':
          return l / r;
        case '%':
          return l % r;
      }
    }

    case 'LogicalExpression': {
      if (node.operator === '&&') {
        const left = evalExpr(node.left, row, rootDir, formulas);
        return left && evalExpr(node.right, row, rootDir, formulas);
      }
      if (node.operator === '||') {
        const left = evalExpr(node.left, row, rootDir, formulas);
        return left || evalExpr(node.right, row, rootDir, formulas);
      }
      throw new Error('Unsupported logical operator');
    }

    case 'CallExpression': {
      const callee = evalExpr(node.callee, row, rootDir, formulas);
      const args = node.args.map((a) => evalExpr(a, row, rootDir, formulas));
      if (typeof callee === 'function') {
        return callee(...args);
      }
      // method call like file.inFolder(...) we want to support:
      // if callee is a property, we may need to interpret MemberExpression specially
      throw new Error('Callee is not a function');
    }
  }
}

/**
 * Creates an MDX JSX element node for rendering Obsidian Bases views.
 * Transforms query results into the format expected by the ObsidianBasesViews component.
 */
async function createViewsNode(
  viewResults: any[][],
  views: Array<{
    type: string;
    name: string;
    order?: string[];
    [key: string]: any;
  }>,
  siteHostname: string,
  properties?: Record<string, { displayName?: string; [key: string]: any }>,
  siteId?: string,
): Promise<MdxJsxFlowElement> {
  // If no views specified, default to table view
  if (views.length === 0) {
    views = [{ type: 'table', name: 'Table', order: ['file.name'] }];
  }

  // Transform each view's results into the expected format
  const viewData = viewResults.map((results, index) => {
    const view = views[index];
    const columns = view?.order ?? ['file.name'];

    const rows = results.map((result) => ({
      path: result.path,
      appPath: result.appPath,
      metadata: result.metadata as Record<string, any>,
    }));

    // Calculate summaries if specified
    let summaries:
      | Record<string, { value: number | string | null; function: string }>
      | undefined;
    if (view?.summaries && Object.keys(view.summaries).length > 0) {
      summaries = {};
      for (const [column, summaryFunction] of Object.entries(view.summaries)) {
        summaries[column] = {
          value: calculateSummary(rows, column, summaryFunction as string),
          function: summaryFunction as string,
        };
      }
    }

    return {
      view,
      columns,
      rows,
      summaries,
      properties,
    };
  });

  // Fetch all blob paths for the site
  let allSitePaths: string[] = [];
  if (siteId) {
    const blobs = await prisma.blob.findMany({
      where: { siteId },
      select: { path: true },
    });
    allSitePaths = blobs
      .map((blob) => blob.path)
      .filter((path) => !isEnvFile(path));
  }

  // Pass JSON strings as props and parse inside the component
  const attrs: MdxJsxAttribute[] = [
    {
      type: 'mdxJsxAttribute',
      name: 'viewData',
      value: JSON.stringify(viewData),
    },
    {
      type: 'mdxJsxAttribute',
      name: 'siteHostname',
      value: siteHostname || '',
    },
    {
      type: 'mdxJsxAttribute',
      name: 'allSitePaths',
      value: JSON.stringify(allSitePaths),
    },
  ];

  return {
    type: 'mdxJsxFlowElement',
    name: 'ObsidianBasesViews',
    attributes: attrs,
    children: [],
  };
}

/**
 * Calculate summary for a column based on the summary function name
 */
function calculateSummary(
  rows: any[],
  column: string,
  summaryFunction: string,
): number | string | null {
  // Extract values for the column
  const values = rows
    .map((row) => {
      if (column === 'file.name') {
        return null; // file.name doesn't make sense for summaries
      }
      return row.metadata?.[column];
    })
    .filter((v) => v !== null && v !== undefined);

  if (values.length === 0) return null;

  // Convert to numbers for numeric summaries
  const numericValues = values.map((v) => Number(v)).filter((n) => !isNaN(n));

  switch (summaryFunction.toLowerCase()) {
    // Numeric summaries
    case 'average':
      if (numericValues.length === 0) return null;
      return numericValues.reduce((a, b) => a + b, 0) / numericValues.length;

    case 'min':
      if (numericValues.length === 0) return null;
      return Math.min(...numericValues);

    case 'max':
      if (numericValues.length === 0) return null;
      return Math.max(...numericValues);

    case 'sum':
      if (numericValues.length === 0) return null;
      return numericValues.reduce((a, b) => a + b, 0);

    case 'range':
      if (numericValues.length === 0) return null;
      return Math.max(...numericValues) - Math.min(...numericValues);

    case 'median':
      if (numericValues.length === 0) return null;
      const sorted = [...numericValues].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 0
        ? (sorted[mid - 1]! + sorted[mid]!) / 2
        : sorted[mid]!;

    case 'stddev':
      if (numericValues.length === 0) return null;
      const mean =
        numericValues.reduce((a, b) => a + b, 0) / numericValues.length;
      const variance =
        numericValues.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) /
        numericValues.length;
      return Math.sqrt(variance);

    // Date summaries
    case 'earliest':
      const dates = values
        .map((v) => new Date(v))
        .filter((d) => !isNaN(d.getTime()));
      if (dates.length === 0) return null;
      return new Date(Math.min(...dates.map((d) => d.getTime()))).toISOString();

    case 'latest':
      const latestDates = values
        .map((v) => new Date(v))
        .filter((d) => !isNaN(d.getTime()));
      if (latestDates.length === 0) return null;
      return new Date(
        Math.max(...latestDates.map((d) => d.getTime())),
      ).toISOString();

    // Boolean summaries
    case 'checked':
      return values.filter((v) => v === true || v === 'true').length;

    case 'unchecked':
      return values.filter((v) => v === false || v === 'false').length;

    // Generic summaries
    case 'empty':
      return rows.length - values.length;

    case 'filled':
      return values.length;

    case 'unique':
      return new Set(values).size;

    default:
      return null;
  }
}

export default remarkObsidianBases;
