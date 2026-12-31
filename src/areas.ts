import type { LayerId, LayerInfo, Mode } from './model.ts';

/** 1つの国や街に限られるレイヤー。同時に1つだけ選ぶ。 */
export interface Area {
  id: string;
  mode: Mode;
  /** 選択肢と見出しに出す名前 */
  name: string;
  /** 一覧のタブに出す名前 */
  tab: string;
  /** 南、西、北、東の端（度） */
  box: [number, number, number, number];
  layers: LayerId[];
  about: string;
}

export const AREAS: Area[] = [
  {
    id: 'paris', mode: 'humanity', name: 'パリのレンタサイクル', tab: 'パリ', box: [48.79, 2.215, 48.925, 2.475], layers: ['velo'],
    about: 'パリと周りの町の貸し出し場所ごとの、自転車と空いている駐輪機の台数です。提供元の値は、約1時間前の観測です。',
  },
  {
    id: 'finland', mode: 'humanity', name: 'フィンランド周辺の船と列車', tab: 'フィンランド', box: [58.9, 19, 66.2, 30.5], layers: ['ship', 'train'],
    about: '船は過去30分、列車は過去15分に届いた最後の位置です。漁船は提供元が配信していません。プレジャーボートと、種類の分からない船は出していません。',
  },
];

const FIN = {
  mode: 'humanity' as const, kind: '観測値' as const, source: 'Fintraffic / digitraffic.fi', sourceUrl: 'https://www.digitraffic.fi/en/',
  license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
};
export const AREA_LAYERS: LayerInfo[] = [
  {
    id: 'velo', mode: 'humanity', name: 'パリのレンタサイクル', shape: 'disc', tab: 'パリ', kind: '観測値', unit: 'か所',
    source: 'Paris Data（Vélib’ Métropole）', sourceUrl: 'https://opendata.paris.fr/explore/dataset/velib-disponibilite-en-temps-reel/',
    license: 'ODbL 1.0', licenseUrl: 'https://opendatacommons.org/licenses/odbl/1-0/', intervalText: '10分ごと（選んでいる間だけ）', about: AREAS[0].about,
  },
  { ...FIN, id: 'ship', name: '船', shape: 'disc', tab: '船', unit: '隻', intervalText: '2分ごと（選んでいる間だけ）', about: AREAS[1].about },
  { ...FIN, id: 'train', name: '列車', shape: 'block', tab: '列車', unit: '本', intervalText: '1分ごと（選んでいる間だけ）', about: AREAS[1].about },
];
