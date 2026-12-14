import { useEffect } from 'react';

interface AboutPanelProps {
  open: boolean;
  onClose: () => void;
}

const REPO_URL = 'https://github.com/travvvb/gdi-es-dashboard';
const ISSUES_URL = `${REPO_URL}/issues`;

const FAQ: Array<{ question: string; answer: string }> = [
  {
    question: 'What is YKDD?',
    answer:
      'YKDD is Gudai-Darri Mine Airport in the East Pilbara, Western Australia. It is also published under the secondary identifier OOD. The dashboard is a single viewscreen for the aerodrome and the surrounding 100 km operating area.',
  },
  {
    question: 'Why is everything limited to 100 km?',
    answer:
      'The outer ring is the operational scope. Incidents, aircraft, weather stations, waypoints and map overlays outside it are deliberately filtered out so the picture stays relevant to YKDD. The map opens framed to the 60 km alert ring; the 100 km ring is still drawn when you zoom out.',
  },
  {
    question: 'Where does the data come from?',
    answer:
      'Public sources: Emergency WA warnings and fire danger, Main Roads WA, BoM METARs, Open-Meteo forecasts, FlightAware movements and live tracks, community ADS-B feeds, Landgate MyFireWatch hotspots, OpenStreetMap roads and railways, and fixed aerodrome reference data.',
  },
  {
    question: 'How fresh is the picture?',
    answer:
      'Live feeds refresh on their own schedules, typically every 30 seconds to 15 minutes, and the stream pushes updates as they arrive. The page no longer reloads itself; press REFRESH in the HUD to fetch a fresh snapshot without moving the map. The footer shows each feed’s last success time.',
  },
  {
    question: 'What triggers the red alerts?',
    answer:
      'Emergency WA incidents and MyFireWatch hotspots raise an alert inside three rings: 60 km around YKDD, 20 km around Auski Roadhouse and 10 km around Youngaleena Bunlima. A trigger is assigned to the tightest ring that contains it, so nearby community alerts are not hidden by the broader airport ring. The SOUND toggle in the HUD enables audible tones; browsers require a click before sound can play.',
  },
  {
    question: 'What happens when I acknowledge an alert?',
    answer:
      'ACK moves the alert into the acknowledged list under the airport information at the top right, so the banner stays quiet for that trigger. A new or changed alert raises the banner again. The list keeps the last 12 hours; remove individual entries with × or clear the whole list.',
  },
  {
    question: 'Does this replace official sources?',
    answer:
      'No. It is a situational-awareness aid assembled from public data. Always confirm with the official Emergency WA, BoM, Airservices and company sources before making an operational decision.',
  },
  {
    question: 'Why do aircraft sometimes freeze in place?',
    answer:
      'Terrestrial ADS-B coverage in the Pilbara drops low-altitude targets. A track marked LAST KNOWN is retained for 10 minutes at its final reported position, then removed. A lost target is not evidence of an accident. Aircraft scheduled to depart YKDD can appear as STANDBY at the apron while they wait for departure.',
  },
];

export function AboutPanel({ open, onClose }: AboutPanelProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="about-backdrop" onClick={onClose} role="presentation">
      <section
        className="about-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="about-head">
          <div>
            <span className="about-kicker">ABOUT THIS VIEW</span>
            <h2 id="about-title">Gudai-Darri // YKDD / OOD Ops</h2>
          </div>
          <button type="button" className="about-close" onClick={onClose} aria-label="Close about panel">
            ✕
          </button>
        </header>

        <div className="about-body">
          <p>
            A compact operational picture for Gudai-Darri Mine Airport and the surrounding
            East Pilbara. It brings aviation weather, scheduled movements, ADS-B traffic,
            emergency warnings, fire danger and satellite hotspots onto one map, limited to a
            100 km radius around the aerodrome. YKDD is also known as OOD.
          </p>
          <p>
            The view is built for quick orientation, not for navigation or dispatch. Data is
            public, best-effort and can lag, drop out or be incomplete.
          </p>

          <h3>Frequently asked</h3>
          <div className="about-faq">
            {FAQ.map((item) => (
              <details key={item.question}>
                <summary>{item.question}</summary>
                <p>{item.answer}</p>
              </details>
            ))}
          </div>

          <div className="about-contact">
            <span className="about-kicker">SOURCE &amp; ISSUES</span>
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GITHUB.COM/TRAVVVB/GDI-ES-DASHBOARD ↗
            </a>
            <a href={ISSUES_URL} target="_blank" rel="noreferrer">
              REPORT AN ISSUE ↗
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
