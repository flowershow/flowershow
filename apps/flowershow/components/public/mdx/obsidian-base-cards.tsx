'use client';

import { matchLinkTarget } from '@flowershow/core';
import {
  Box,
  Card,
  CardActionArea,
  CardContent,
  Typography,
} from '@mui/material';
import Link from 'next/link';
import React from 'react';
import { autolinkText } from '@/components/public/mdx/autolink-text';
import Image from '@/components/public/site-image';
import { resolveContentLink } from '@/lib/resolve-link';
import { extractWikiLinkTarget } from '@/lib/utils';

type Row = {
  path: string;
  appPath: string;
  metadata: Record<string, any>;
};

export interface ObsidianBaseCardsProps {
  cardSize?: number;
  image?: string;
  imageFit?: 'contain' | 'cover';
  imageAspectRatio?: number;
  rows: string;
  siteHostname: string;
  order?: string[];
  allSitePaths?: string;
  properties?: string;
}

/**
 * next/image `sizes` for a card. The grid is `repeat(auto-fit, minmax(cardSize, 1fr))`,
 * so cards stretch past cardSize; claiming `${cardSize}px` made the optimiser pick
 * w=256 and object-fit scaled it up (blurry). Overestimate instead.
 */
export const cardImageSizes = (cardSize: number): string =>
  `(max-width: ${cardSize * 2 + 80}px) 100vw, (max-width: 1024px) 50vw, 33vw`;

export const ObsidianBaseCards: React.FC<ObsidianBaseCardsProps> = (props) => {
  const rows = JSON.parse(props.rows) as Row[];
  const siteHostname = props.siteHostname;
  const cardSize = props.cardSize || 200;
  const imageField = props.image;
  const imageFit = props.imageFit || 'contain';
  const imageAspectRatio = props.imageAspectRatio || 1;
  const order = props.order || ['file.name'];
  const allSitePaths = props.allSitePaths
    ? (JSON.parse(props.allSitePaths) as string[])
    : [];
  const properties = props.properties
    ? (JSON.parse(props.properties) as Record<
        string,
        { displayName?: string; [key: string]: any }
      >)
    : undefined;

  if (rows.length === 0) {
    return (
      <Box
        sx={{
          my: 2,
          p: 2,
          textAlign: 'center',
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          bgcolor: 'background.default',
        }}
      >
        <Typography color="text.secondary">No results found</Typography>
      </Box>
    );
  }

  const getFieldValue = (row: Row, field: string): any => {
    if (field === 'file.name') {
      const pathParts = row.path.split('/');
      return pathParts[pathParts.length - 1]?.replace(/\.(md|mdx)$/, '') || '';
    }
    // Check if this is a formula property
    if (field.startsWith('formula.')) {
      const formulaName = field.substring(8); // Remove "formula." prefix
      return row.metadata?.__formulas?.[formulaName];
    }
    return row.metadata?.[field];
  };

  const getDisplayName = (field: string) => {
    // Check if there's a custom displayName in properties
    if (properties) {
      // Try exact match first (e.g., "formula.reading_time")
      if (properties[field]?.displayName) {
        return properties[field].displayName;
      }

      // Try with note. prefix (e.g., "note.author" for "author")
      if (properties[`note.${field}`]?.displayName) {
        return properties[`note.${field}`]!.displayName;
      }
    }

    // Handle formula properties
    if (field.startsWith('formula.')) {
      return field.substring(8);
    }
    return field;
  };

  const renderFieldValue = (
    row: Row,
    field: string,
    fieldIndex: number,
  ): React.ReactNode => {
    const value = getFieldValue(row, field);

    if (value === null || value === undefined) {
      return null;
    }

    // First field (usually file.name) is the title
    if (fieldIndex === 0) {
      return (
        <Typography
          key={field}
          variant="h6"
          component="div"
          sx={{
            mb: 1,
            fontWeight: 600,
            fontSize: '1rem',
          }}
        >
          {value}
        </Typography>
      );
    }

    // Handle wiki links - render as clickable links
    let displayValue: React.ReactNode;
    const target =
      typeof value === 'string' ? extractWikiLinkTarget(value) : null;
    if (target) {
      const filePath =
        matchLinkTarget(
          target,
          allSitePaths.map((p) => ({ path: p })),
        )?.path ?? target;
      const urlPath = resolveContentLink({
        target: filePath,
        siteHostname,
      });

      displayValue = (
        <Link
          href={urlPath}
          style={{
            color: '#1976d2',
            textDecoration: 'none',
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.textDecoration = 'underline';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.textDecoration = 'none';
          }}
        >
          {target}
        </Link>
      );
    } else {
      displayValue = autolinkText(String(value));
    }

    // Other fields are displayed as metadata
    return (
      <Box key={field}>
        <Typography
          variant="body2"
          component="span"
          sx={{ fontWeight: 500, mr: 0.5 }}
        >
          {getDisplayName(field)}:
        </Typography>
        <Typography variant="body2" component="span" color="text.secondary">
          {displayValue}
        </Typography>
      </Box>
    );
  };

  const getImage = (row: Row): string | null => {
    if (!imageField) return null;

    // Extract the field name from patterns like "note.image"
    const fieldName = imageField.split('.').pop() || imageField;
    const imageValue = row.metadata?.[fieldName];

    if (!imageValue) return null;

    // Check if it's a wiki link
    const wikiTarget =
      typeof imageValue === 'string' ? extractWikiLinkTarget(imageValue) : null;
    if (wikiTarget !== null) {
      const filePath =
        matchLinkTarget(
          wikiTarget,
          allSitePaths.map((p) => ({ path: p })),
        )?.path ?? wikiTarget;
      return resolveContentLink({
        target: filePath,
        siteHostname,
      });
    }

    // If it's already a full URL, return it
    if (
      typeof imageValue === 'string' &&
      (imageValue.startsWith('http://') || imageValue.startsWith('https://'))
    ) {
      return imageValue;
    }

    return imageValue;
  };

  return (
    <Box className="not-prose" sx={{ my: 3 }}>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: `repeat(auto-fit, minmax(${cardSize}px, 1fr))`,
          gap: 2,
        }}
      >
        {rows.map((row, index) => {
          const linkUrl = resolveContentLink({
            target: row.path,
            siteHostname,
          });
          const image = getImage(row);
          const isHexColor = image?.startsWith('#') && image.length === 7;
          // Prioritize images in the first 6 cards (likely above the fold)
          const isPriorityImage = index < 6;
          const titleField = order[0];
          const titleNode = titleField
            ? renderFieldValue(row, titleField, 0)
            : null;
          const metadataNodes = order
            .slice(1)
            .map((field, fieldIndex) =>
              renderFieldValue(row, field, fieldIndex + 1),
            )
            .filter((node) => node !== null);
          const hasMetadata = metadataNodes.length > 0;

          return (
            <Card
              key={`${row.path}-${index}`}
              sx={{
                position: 'relative',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: 'none',
                border: '1px solid #ebebeb',
              }}
            >
              {/* The link's ::after covers the whole card, so the metadata
                  stays clickable without nesting its links inside this one. */}
              <CardActionArea
                component={Link}
                href={linkUrl}
                aria-label={
                  titleNode ? undefined : getFieldValue(row, 'file.name')
                }
                sx={{
                  position: 'static',
                  '&::after': {
                    content: '""',
                    position: 'absolute',
                    inset: 0,
                  },
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'stretch',
                  justifyContent: 'flex-start',
                  flexGrow: hasMetadata ? undefined : 1,
                }}
              >
                {image && (
                  <Box
                    sx={{
                      position: 'relative',
                      width: '100%',
                      aspectRatio: `1 / ${imageAspectRatio}`,
                      bgcolor: isHexColor ? image : 'grey.100',
                      overflow: 'hidden',
                    }}
                  >
                    {!isHexColor && (
                      <Image
                        src={image}
                        alt={getFieldValue(row, 'file.name')}
                        fill
                        sizes={cardImageSizes(cardSize)}
                        fetchPriority={isPriorityImage ? 'high' : 'auto'}
                        style={{
                          objectFit: imageFit,
                        }}
                      />
                    )}
                  </Box>
                )}
                {titleNode && (
                  <CardContent
                    sx={{
                      p: 2,
                      pb: hasMetadata ? 0 : undefined,
                      flexGrow: hasMetadata ? undefined : 1,
                    }}
                  >
                    {titleNode}
                  </CardContent>
                )}
              </CardActionArea>
              {hasMetadata && (
                <CardContent
                  sx={{
                    flexGrow: 1,
                    px: 2,
                    pt: titleNode ? 0 : 2,
                    '&:last-child': { pb: 2 },
                    '& a': { position: 'relative', zIndex: 1 },
                  }}
                >
                  {metadataNodes}
                </CardContent>
              )}
            </Card>
          );
        })}
      </Box>
    </Box>
  );
};
