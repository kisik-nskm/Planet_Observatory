import type { Topology } from 'topojson-specification';
import world from 'world-atlas/countries-50m.json';
import { App } from './app.ts';
import { AuroraFeed } from './feeds/aurora.ts';
import { BuoyFeed } from './feeds/buoy.ts';
import { fireSource } from './feeds/fire.ts';
import { NewsFeed } from './feeds/news.ts';
import { OrcaFeed } from './feeds/orca.ts';
import { OsmFeed } from './feeds/osm.ts';
import { paperSource } from './feeds/papers.ts';
import { QuakeFeed } from './feeds/quake.ts';
import { dropSource, trafficSource } from './feeds/radar.ts';
import { RadioFeed } from './feeds/radio.ts';
import { SatelliteFeed } from './feeds/satellite.ts';
import { SetFeed } from './feeds/sets.ts';
import { SignalFeed } from './feeds/signal.ts';
import { SondeFeed } from './feeds/sonde.ts';
import { SpaceFeed } from './feeds/space.ts';
import { WikiFeed } from './feeds/wiki.ts';
import { roadSource, shipSource, trainSource, veloSource, walkSource } from './feeds/areas.ts';
import { Hub } from './hub.ts';
import type { LayerId } from './model.ts';
import { countryFinder, countryIndex } from './places.ts';
import './styles.css';

const topology = world as unknown as Topology;
/** Wikipedia は通信量が多いため、スマートフォンの幅で開いたときは OFF から始める。幅は styles.css の区切りと同じ。 */
const off: LayerId[] = matchMedia('(max-width: 959px)').matches ? ['wiki'] : [];
let sonde!: SondeFeed;
let buoy!: BuoyFeed;
let satellite!: SatelliteFeed;
const country = countryFinder(topology);
const places = countryIndex(topology);
let wiki!: WikiFeed;

const app = new App(document.querySelector<HTMLElement>('#app')!, topology, Date.now, {
  retry: (id) => hub.retry(id),
  toggle: (id, on) => hub.setOn(id, on),
  mode: (mode) => hub.setMode(mode),
  area: (ids) => hub.setArea(ids),
  select: (item) => {
    sonde.select(item?.layer === 'sonde' ? item.id : null);
    buoy.select(item?.layer === 'buoy' ? item.id : null);
  },
  showKind: (kind, on) => satellite.show(kind, on),
  showBots: (on) => wiki.showBots(on),
}, off);

const hub = new Hub((changed) => ({
  sonde: sonde = new SondeFeed(changed('sonde')),
  quake: new QuakeFeed(changed('quake')),
  aurora: new AuroraFeed(changed('aurora')),
  space: new SpaceFeed(changed('space')),
  satellite: satellite = new SatelliteFeed(changed('satellite'), country),
  radio: new RadioFeed(changed('radio'), country),
  signal: new SignalFeed(changed('signal'), country),
  orca: new OrcaFeed(changed('orca')),
  buoy: buoy = new BuoyFeed(changed('buoy')),
  fire: new SetFeed(changed('fire'), fireSource(country)),
  news: new NewsFeed(changed('news')),
  wiki: wiki = new WikiFeed(changed('wiki')),
  osm: new OsmFeed(changed('osm'), country),
  paper: new SetFeed(changed('paper'), paperSource(places)),
  traffic: new SetFeed(changed('traffic'), trafficSource(places)),
  drop: new SetFeed(changed('drop'), dropSource(places)),
  velo: new SetFeed(changed('velo'), veloSource()),
  ship: new SetFeed(changed('ship'), shipSource()),
  train: new SetFeed(changed('train'), trainSource()),
  road: new SetFeed(changed('road'), roadSource()),
  walk: new SetFeed(changed('walk'), walkSource()),
}), (id, state) => app.setLayer(id, state), () => app.quiet());

for (const id of off) hub.setOn(id, false);
hub.run();
setInterval(() => app.tick(), 5000);
