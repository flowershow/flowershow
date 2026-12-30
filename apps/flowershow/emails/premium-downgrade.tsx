import { Markdown } from '@react-email/components';
import { EmailLayout } from './components/email-layout';

interface PremiumDowngradeEmailProps {
  userName: string;
  endDate: string;
}

export function PremiumDowngradeEmail({
  userName = 'there',
  endDate = 'January 31, 2027',
}: PremiumDowngradeEmailProps) {
  return (
    <EmailLayout previewText="Your Flowershow subscription has been cancelled">
      <Markdown
        markdownCustomStyles={{
          p: { fontSize: '16px', lineHeight: '26px', color: '#484848' },
        }}
      >
        {`Hi ${userName},

Your Flowershow subscription has been cancelled. It stays active until ${endDate}, and you won't be charged again.

Thanks for being with us — we really appreciate that you gave Flowershow a try.

If you cancelled because something was missing, too limited, too expensive, or just not the right fit, we'd genuinely love to hear it. You can simply reply to this email — every reply goes to a real person and helps us improve Flowershow.

And if you decide to keep using Flowershow, that's wonderful too.

Thanks again,
The Flowershow team`}
      </Markdown>
    </EmailLayout>
  );
}

export default PremiumDowngradeEmail;
