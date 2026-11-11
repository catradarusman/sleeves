export const SOUND_CONTRACT = process.env.NEXT_PUBLIC_SOUND_CONTRACT as `0x${string}`;
export const SLEEVES_CONTRACT = process.env.NEXT_PUBLIC_SLEEVES_CONTRACT as `0x${string}`;
export const CHAIN_ID = 8453; // Base Mainnet
export const CHAIN_ID_TESTNET = 84532; // Base Sepolia
export const TOTAL_SECONDS = 273;

// SleevesMinter. Unset until the Highlight cutover: the site keeps linking to
// Highlight, and /claim shows nothing to buy.
export const MINTER_CONTRACT = process.env.NEXT_PUBLIC_MINTER_CONTRACT as `0x${string}` | undefined;
export const CLAIM_ENABLED = !!MINTER_CONTRACT;
export const HIGHLIGHT_MINT_URL =
  "https://highlight.xyz/mint/base:0x4428be530724b5ee47e4cb0061f77024933a4dc3";

// Chainlink ETH / USD on Base, 8 decimals. Only for the "~$" next to the price.
export const ETH_USD_FEED = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70" as const;
