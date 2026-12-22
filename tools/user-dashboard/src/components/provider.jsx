import {
  siApple,
  siAtlassian,
  siDiscord,
  siDropbox,
  siFacebook,
  siFigma,
  siGithub,
  siGitlab,
  siGoogle,
  siHuggingface,
  siKakaotalk,
  siKick,
  siLine,
  siLinear,
  siNaver,
  siNotion,
  siPaypal,
  siRailway,
  siReddit,
  siRoblox,
  siSpotify,
  siTiktok,
  siTwitch,
  siVercel,
  siVk,
  siWechat,
  siX,
  siZoom,
} from 'simple-icons'
import { Icon } from './pieces'

/** By Better Auth's name for the provider. */
const MARKS = {
  apple: siApple,
  atlassian: siAtlassian,
  discord: siDiscord,
  dropbox: siDropbox,
  facebook: siFacebook,
  figma: siFigma,
  github: siGithub,
  gitlab: siGitlab,
  google: siGoogle,
  huggingface: siHuggingface,
  kakao: siKakaotalk,
  kick: siKick,
  line: siLine,
  linear: siLinear,
  naver: siNaver,
  notion: siNotion,
  paypal: siPaypal,
  railway: siRailway,
  reddit: siReddit,
  roblox: siRoblox,
  spotify: siSpotify,
  tiktok: siTiktok,
  twitch: siTwitch,
  twitter: siX,
  vercel: siVercel,
  vk: siVk,
  wechat: siWechat,
  zoom: siZoom,
}

/** What stands for a sign-in method: a password's key, a provider's logo. */
export const MethodMark = ({ id, name }) =>
  id === 'credential' ? <Icon name="key" /> : <ProviderMark id={id} name={name} />

/** The logo of a sign-in provider in the colour of the text, or its first letter. */
export function ProviderMark({ id, name }) {
  const mark = Object.hasOwn(MARKS, id) ? MARKS[id] : undefined
  return mark ? (
    <svg className="provider-mark" viewBox="0 0 24 24" aria-hidden="true">
      <path d={mark.path} />
    </svg>
  ) : (
    <span className="provider-mark" aria-hidden="true">
      {String(name || id)
        .charAt(0)
        .toUpperCase()}
    </span>
  )
}
