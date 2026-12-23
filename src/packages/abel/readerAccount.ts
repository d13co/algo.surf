/**
 * The account abel's simulates are sent from, per network: any funded account
 * will do, as nothing is signed or sent. A network left out uses the SDK's
 * default, a fee sink.
 */
const READER_ACCOUNTS: Record<string, string | undefined> = {
  // The fee sink, explicitly: the SDK can default to the TestNet/BetaNet one.
  Mainnet: "Y76M3MSY6DKBRHBL7C3NNDXGS5IIMQVQVUAB6MP4XEMMGVF2QWNPL226CA",
  // Genesis account Bank4, not the fee sink: from fnet6 on, the protocol
  // refuses the fee sink as a sender (DisallowFeeSinkSender), in simulate too.
  Fnet: "BANK4QGRKCE6TJ7RTJ66T7PTPSHBKVSEF43FNETXUW2WT6ZGROFBRLSHIM",
};

export const abelReaderAccount: string | undefined = READER_ACCOUNTS[process.env.REACT_APP_NETWORK ?? ""];
