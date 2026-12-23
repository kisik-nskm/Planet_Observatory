import type { Topology } from 'topojson-specification';
import world from 'world-atlas/countries-50m.json';
import { App } from './app.ts';
import { AuroraFeed } from './feeds/aurora.ts';
import { NewsFeed } from './feeds/news.ts';
import { OsmFeed } from './feeds/osm.ts';
import { QuakeFeed } from './feeds/quake.ts';
import { SondeFeed } from './feeds/sonde.ts';
import { WikiFeed } from './feeds/wiki.ts';
import { Hub } from './hub.ts';
import type { LayerId } from './model.ts';
import { countryFinder } from './places.ts';
import './styles.css';

const topology = world as unknown as Topology;
/** Wikipedia は通信量が多いため、スマートフォンの幅で開いたときは OFF から始める。幅は styles.css の区切りと同じ。 */
const off: LayerId[] = matchMedia('(max-width: 959px)').matches ? ['wiki'] : [];
let sonde!: SondeFeed;
let wiki!: WikiFeed;

const app = new App(document.querySelector<HTMLElement>('#app')!, topology, Date.now, {
  retry: (id) => hub.retry(id),
  toggle: (id, on) => hub.setOn(id, on),
  mode: (mode) => hub.setMode(mode),
  select: (item) => sonde.select(item?.layer === 'sonde' ? item.id : null),
  showBots: (on) => wiki.showBots(on),
}, off);

const hub = new Hub((changed) => ({
  sonde: sonde = new SondeFeed(changed('sonde')),
  quake: new QuakeFeed(changed('quake')),
  aurora: new AuroraFeed(changed('aurora')),
  news: new NewsFeed(changed('news')),
  wiki: wiki = new WikiFeed(changed('wiki')),
  osm: new OsmFeed(changed('osm'), countryFinder(topology)),
}), (id, state) => app.setLayer(id, state));

for (const id of off) hub.setOn(id, false);
hub.run();
setInterval(() => app.tick(), 5000);
