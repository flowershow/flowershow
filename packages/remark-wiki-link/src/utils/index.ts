import { filePathToSlug } from '@flowershow/core';
import { slug } from 'github-slugger';

// File type definitions
export type MarkdownFile = `.md` | `.mdx`;

export type ImageFile =
  | `avif`
  | `bmp`
  | `gif`
  | `jpeg`
  | `jpg`
  | `png`
  | `svg`
  | `webp`;

export type AudioFile =
  | `aac`
  | `flac`
  | `m4a`
  | `mp3`
  | `ogg`
  | `opus`
  | `wav`
  | `3gp`;

export type VideoFile = `m4v` | `mkv` | `mov` | `mp4` | `ogv` | `webm`;

export type PdfFile = `pdf`;

export type SupportedFileType =
  | MarkdownFile
  | ImageFile
  | AudioFile
  | VideoFile
  | PdfFile;

export function isMarkdownFile(extension: string): extension is MarkdownFile {
  return extension === 'md' || extension === 'mdx' || extension === '';
}

export function isImageFile(extension: string): extension is ImageFile {
  return ['avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp'].includes(
    extension,
  );
}

export function isAudioFile(extension: string): extension is AudioFile {
  return ['aac', 'flac', 'm4a', 'mp3', 'ogg', 'opus', 'wav', '3gp'].includes(extension);
}

export function isVideoFile(extension: string): extension is VideoFile {
  return ['m4v', 'mkv', 'mov', 'mp4', 'ogv', 'webm'].includes(extension);
}

export function isPdfFile(extension: string): extension is PdfFile {
  return extension === 'pdf';
}

export function isSupportedFileType(
  extension: string,
): extension is SupportedFileType {
  return (
    isMarkdownFile(extension) ||
    isImageFile(extension) ||
    isAudioFile(extension) ||
    isVideoFile(extension) ||
    isPdfFile(extension)
  );
}

const YOUTUBE_PATTERN =
  /^(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/watch\?v=|youtube\.com\/shorts\/|youtu\.be\/)([\w-]{11})/;

const YOUTUBE_SHORTS_PATTERN =
  /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/shorts\//;

export function isYouTubeShortsUrl(value: string): boolean {
  return YOUTUBE_SHORTS_PATTERN.test(value);
}

export function isYouTubeUrl(value: string): boolean {
  return YOUTUBE_PATTERN.test(value);
}

export function getYouTubeEmbedUrl(url: string): string | null {
  const match = url.match(YOUTUBE_PATTERN);
  if (!match) return null;
  const videoId = match[1];

  const qIndex = url.indexOf('?');
  const urlParams = new URLSearchParams(
    qIndex >= 0 ? url.slice(qIndex + 1) : '',
  );
  const start = urlParams.get('t');
  if (start) {
    const startSeconds = parseInt(start.replace(/s$/, ''), 10);
    urlParams.delete('t');
    if (!isNaN(startSeconds)) {
      urlParams.set('start', startSeconds.toString());
    }
  }
  urlParams.delete('v');

  const qs = urlParams.toString();
  return `https://www.youtube.com/embed/${videoId}${qs ? `?${qs}` : ''}`;
}

export const defaultUrlResolver = ({
  filePath,
  heading,
  isEmbed = false,
}: {
  filePath: string;
  heading?: string;
  isEmbed?: boolean;
}): string => {
  if (isEmbed) return filePath;
  const slugPath = filePathToSlug(filePath);
  const headingId = heading ? `#${slug(heading)}` : '';
  if (headingId && slugPath === '/') return headingId;
  return slugPath + headingId;
};
