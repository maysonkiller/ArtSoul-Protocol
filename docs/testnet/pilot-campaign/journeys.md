# Choose a testnet journey

Start from [Public testnet access](https://artsoulprotocol.com/docs-protocol#public-testnet). Browse and draft while the full release is in preparation. When it opens, choose any supported journey. **Open first visit guide** can walk you through the actual controls.

## Artist

1. Choose **Create a profile**. Connect a dedicated test wallet on Base Sepolia and review any sign-in request. Check that the profile belongs to the selected account.
2. Choose **Publish one artwork**. Bring one original media file you can publish, enter its details and review the authorship declaration. Where offered, AI guidance helps you choose a starting price.
3. Pick the price and a supported duration. Choose **Publish Artwork**. Review registration and auction creation as separate wallet requests. Save the resulting work link and auction ID. After an interrupted return, use **Check publication** when offered and inspect the first receipt before retrying. [Publication page](https://artsoulprotocol.com/upload)

## Collector

1. Choose **Browse artworks**, filter the gallery and open an artwork. **Like**, **Would Buy** and **Watching** are discovery signals. You can browse as a guest. [Gallery](https://artsoulprotocol.com/gallery#all)
2. Open an active auction from its card. With an account other than its creator, enter at least the displayed minimum and choose **Review Bid and Deposit**. The deposit is the greater of 10% of the bid and 0.01 test ETH. Compare the wallet request and keep enough test ETH for gas and any outstanding settlement. [Bidding guide](../TESTER_GUIDE.md#bid)
3. Check **Bid Activity** and the current deadline after confirmation. A late bid can extend the auction. After close, the winning wallet reviews any outstanding amount and chooses **Complete Settlement & Mint NFT** within the displayed payment window. If outbid, check for the returned deposit or **Withdrawable balance** on that issuer. [Settlement](https://artsoulprotocol.com/docs-protocol#settlement)
4. Reopen the site-generated work link after indexing. Check Creator, First Collector, current owner and sale history. Where resale is enabled, the owner can list at or above the floor and a different wallet can buy at the displayed price. Check ownership and the receipt before retrying an interrupted action. [Provenance and resale](https://artsoulprotocol.com/docs-protocol#provenance-resale)

## Collection author

1. Choose **Design a collection**. Individuals and projects can use the builder. [Collection builder](https://artsoulprotocol.com/collection-builder)
2. Choose **First artwork auction and public mint**, **Edition auction then public mint** or **Free allowlist with a fixed mint price**. Enter the collection name, description and maximum supply. Check the price, opening time and available items for each phase.
3. Choose **Save draft**. Reopen **Manage drafts** in the same browser and verify the saved fields. **Download draft** keeps a separate copy. A local draft stays unpublished.
4. For publishing, use the actions listed on the public status page once available. The release operator must verify the live buyer path for each format before inviting participants to publish or mint collections.

### Free allowlist mint

1. As the author, open **Phases**. Under **Allowlist wallets and mint allowances**, enter one wallet address and its allowance per line, separated by a comma. Set **Mint price (ETH)** to the price per NFT, including zero for a free NFT. Membership is free. Keep the draft with the full wallet list private.
2. On the release that supports collection publishing, confirm the creation receipt and review the phases for that collection address. Once locked, save the private allowlist manifest. Enter one member address under **Member wallet for individual proof** and choose **Download individual proof**. Send just that file and the collector link to that member.
3. As the member, open the collector link, connect the matching wallet on Base Sepolia and load the file under **Individual allowlist proof**. Check the mint window, supply, your remaining allowance and the price per NFT. Review one mint in your wallet. After confirmation, the page shows the token number. A zero-priced NFT still requires test network gas.

If a control, payment or wallet return behaves unexpectedly, record the page, device, what you expected and any public receipt. [Feedback](feedback.md)
