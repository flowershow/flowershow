import {
  type GitHubAppCallbackError,
  GitHubAppCallbackSuccessQuerySchema,
} from '@flowershow/api-contract';
import { NextResponse } from 'next/server';
import { env } from '@/env.mjs';

const isSecure =
  env.NEXT_PUBLIC_VERCEL_ENV === 'production' ||
  env.NEXT_PUBLIC_VERCEL_ENV === 'preview';
const protocol = isSecure ? 'https' : 'http';

/**
 * GitHub App installation success page
 * This page handles both popup and regular window scenarios
 * GET /api/github-app/callback-success
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const parsedQuery = GitHubAppCallbackSuccessQuerySchema.safeParse({
    setup_action: searchParams.get('setup_action') ?? undefined,
    error: searchParams.get('error') ?? undefined,
  });
  const setupAction = parsedQuery.success
    ? (parsedQuery.data.setup_action ?? 'install')
    : 'install';
  const error = parsedQuery.success ? parsedQuery.data.error : undefined;

  if (error) {
    return new NextResponse(noticeHtml(errorNotices[error]), {
      headers: { 'Content-Type': 'text/html' },
    });
  }

  if (setupAction === 'request') {
    return new NextResponse(noticeHtml(requestSentNotice), {
      headers: { 'Content-Type': 'text/html' },
    });
  }

  // Return an HTML page that detects if it's in a popup and acts accordingly
  const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>GitHub Connected</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
    }
    .container {
      text-align: center;
      padding: 2rem;
    }
    .icon {
      font-size: 4rem;
      margin-bottom: 1rem;
      animation: checkmark 0.5s ease-in-out;
    }
    @keyframes checkmark {
      0% { transform: scale(0); }
      50% { transform: scale(1.2); }
      100% { transform: scale(1); }
    }
    h1 {
      font-size: 2rem;
      margin: 0 0 0.5rem 0;
      font-weight: 600;
    }
    p {
      font-size: 1.125rem;
      margin: 0;
      opacity: 0.9;
    }
    .spinner {
      display: inline-block;
      width: 20px;
      height: 20px;
      border: 3px solid rgba(255,255,255,.3);
      border-radius: 50%;
      border-top-color: white;
      animation: spin 1s ease-in-out infinite;
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="icon">✓</div>
    <h1>GitHub Connected!</h1>
    <p>Your repositories are now accessible. <span class="spinner"></span></p>
  </div>
  <script>
    (function() {
      const setupAction = '${setupAction}';
      
      // Check if opened in a popup window
      if (window.opener && !window.opener.closed) {
        try {
          // Notify parent window with the full origin
          window.opener.postMessage(
            { type: 'github-app-installed', setupAction },
            '${protocol}://${env.NEXT_PUBLIC_CLOUD_DOMAIN}'
          );
          
          // Close popup after a short delay to show success message
          setTimeout(() => {
            window.close();
          }, 1000);
        } catch (error) {
          console.error('Failed to notify parent window:', error);
          // Fallback: redirect if can't close
          setTimeout(() => {
            window.location.href = setupAction === 'update' 
              ? '/settings/github'
              : '/new';
          }, 1500);
        }
      } else {
        // Not in popup, redirect normally
        setTimeout(() => {
          window.location.href = setupAction === 'update'
            ? '/settings/github'
            : '/new';
        }, 1500);
      }
    })();
  </script>
</body>
</html>
  `;

  return new NextResponse(html, {
    headers: {
      'Content-Type': 'text/html',
    },
  });
}

interface Notice {
  title: string;
  icon: string; // HTML entity
  paragraphs: string[]; // trusted static HTML only
}

/**
 * Shown when an org member who is not an owner requested the app
 * (setup_action=request). Nothing is installed yet.
 */
const requestSentNotice: Notice = {
  title: 'Request sent',
  icon: '&#9203;',
  paragraphs: [
    'Only a GitHub organization owner can install the Flowershow GitHub App. GitHub has sent them your request.',
    'Once an owner approves it, come back to Flowershow and connect your repository again.',
  ],
};

/** Shown when the callback refused to link an installation. */
const errorNotices: Record<GitHubAppCallbackError, Notice> = {
  unverified_installation: {
    title: 'Could not connect',
    icon: '&#9888;',
    paragraphs: [
      'We could not confirm that your GitHub account has access to this installation, so we have not connected it to your Flowershow account.',
      'If you installed the app on an organization, approve the Flowershow authorization step on GitHub when asked, then try again. If you still see this, ask an organization owner to connect it, or sign in to Flowershow with the GitHub account that installed it.',
    ],
  },
  session_mismatch: {
    title: 'Could not connect',
    icon: '&#9888;',
    paragraphs: [
      'This GitHub connection was started from a different Flowershow account, or you are no longer signed in.',
      'Sign in to Flowershow with the account you want to connect, then start again from Flowershow.',
    ],
  },
  state_expired: {
    title: 'Could not connect',
    icon: '&#9888;',
    paragraphs: [
      'This GitHub connection link has expired, was already used, or was started in another browser or tab.',
      'Go back to Flowershow and start connecting GitHub again.',
    ],
  },
};

/**
 * A page that does not notify the opener (which would refresh as if the
 * install had succeeded) and does not auto-close.
 */
function noticeHtml({ title, icon, paragraphs }: Notice) {
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
    }
    .container { text-align: center; padding: 2rem; max-width: 32rem; }
    .icon { font-size: 4rem; margin-bottom: 1rem; }
    h1 { font-size: 2rem; margin: 0 0 0.75rem 0; font-weight: 600; }
    p { font-size: 1.125rem; margin: 0 0 0.75rem 0; opacity: 0.9; line-height: 1.5; }
    button, a.button {
      margin-top: 1rem;
      display: inline-block;
      padding: 0.6rem 1.2rem;
      border-radius: 0.5rem;
      border: 1px solid rgba(255,255,255,.6);
      background: transparent;
      color: white;
      font-size: 1rem;
      text-decoration: none;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="icon">${icon}</div>
    <h1>${title}</h1>
    ${paragraphs.map((p) => `<p>${p}</p>`).join('\n    ')}
    <button id="close" type="button">Close</button>
  </div>
  <script>
    (function() {
      var inPopup = window.opener && !window.opener.closed;
      var btn = document.getElementById('close');
      if (!inPopup) {
        btn.textContent = 'Back to Flowershow';
      }
      btn.addEventListener('click', function() {
        if (inPopup) {
          window.close();
        } else {
          window.location.href = '/';
        }
      });
    })();
  </script>
</body>
</html>
  `;
}
