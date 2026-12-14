/**
 * SentimentIcon — thumbs up / neutral / thumbs down indicator.
 *
 * Matches the reference style: circular outline with colored icon inside.
 * Green = positive (1), Amber = neutral (0), Red = negative (-1).
 * Null/undefined = no icon (blank).
 */

type Sentiment = number | null | undefined;

const COLORS: Record<string, { ring: string; fill: string }> = {
  positive: { ring: '#22c55e', fill: '#22c55e' },
  neutral: { ring: '#f59e0b', fill: '#f59e0b' },
  negative: { ring: '#ef4444', fill: '#ef4444' },
};

function getSentimentKey(baro: Sentiment): keyof typeof COLORS | null {
  if (baro === 1) return 'positive';
  if (baro === 0) return 'neutral';
  if (baro === -1) return 'negative';
  return null;
}

export function SentimentIcon({ baro }: { baro: Sentiment }) {
  const key = getSentimentKey(baro);

  // No icon for unlabeled records
  if (!key) return null;

  const { fill } = COLORS[key];

  return (
    <span
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center"
      title={
        key === 'positive' ? 'Positive' :
        key === 'neutral' ? 'Neutral' : 'Negative'
      }
    >
      <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
        {/* outer ring removed for testing */}

        {key === 'positive' && (
          /* Thumbs up — Font Awesome solid, scaled from 640x640 to fit 24x24 */
          <g transform="scale(0.0375) translate(4, -2)">
            <path
              d="M144 224C161.7 224 176 238.3 176 256L176 512C176 529.7 161.7 544 144 544L96 544C78.3 544 64 529.7 64 512L64 256C64 238.3 78.3 224 96 224L144 224zM334.6 80C361.9 80 384 102.1 384 129.4L384 133.6C384 140.4 382.7 147.2 380.2 153.5L352 224L512 224C538.5 224 560 245.5 560 272C560 291.7 548.1 308.6 531.1 316C548.1 323.4 560 340.3 560 360C560 383.4 543.2 402.9 521 407.1C525.4 414.4 528 422.9 528 432C528 454.2 513 472.8 492.6 478.3C494.8 483.8 496 489.8 496 496C496 522.5 474.5 544 448 544L360.1 544C323.8 544 288.5 531.6 260.2 508.9L248 499.2C232.8 487.1 224 468.7 224 449.2L224 262.6C224 247.7 227.5 233 234.1 219.7L290.3 107.3C298.7 90.6 315.8 80 334.6 80z"
              fill={fill}
            />
          </g>
        )}

        {key === 'neutral' && (
          /* Horizontal line / minus sign */
          <line x1="7" y1="12" x2="17" y2="12" stroke={fill} strokeWidth="2.5" strokeLinecap="round" />
        )}

        {key === 'negative' && (
          /* Thumbs down — Font Awesome solid, scaled from 640x640 to fit 24x24 */
          <g transform="scale(0.0375) translate(4, -2)">
            <path
              d="M448 96C474.5 96 496 117.5 496 144C496 150.3 494.7 156.2 492.6 161.7C513 167.2 528 185.8 528 208C528 217.1 525.4 225.6 521 232.9C543.2 237.1 560 256.6 560 280C560 299.7 548.1 316.6 531.1 324C548.1 331.4 560 348.3 560 368C560 394.5 538.5 416 512 416L352 416L380.2 486.4C382.7 492.7 384 499.5 384 506.3L384 510.5C384 537.8 361.9 559.9 334.6 559.9C315.9 559.9 298.8 549.3 290.4 532.6L234.1 420.3C227.4 407 224 392.3 224 377.4L224 190.8C224 171.4 232.9 153 248 140.8L260.2 131.1C288.6 108.4 323.8 96 360.1 96L448 96zM144 160C161.7 160 176 174.3 176 192L176 448C176 465.7 161.7 480 144 480L96 480C78.3 480 64 465.7 64 448L64 192C64 174.3 78.3 160 96 160L144 160z"
              fill={fill}
            />
          </g>
        )}
      </svg>
    </span>
  );
}
