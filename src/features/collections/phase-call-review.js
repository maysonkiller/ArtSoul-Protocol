import { AbiCoder, Interface, ZeroAddress, ZeroHash, getAddress, keccak256 } from 'ethers';
import { hasAllowlistMint, hasFirstWorkMint, parseDraft, parseEth, reviewConfig, scheduleTimestamp, supportsPhaseCallReview } from './launch-config.js';
import { createAllowlistManifest } from './allowlist.js';
import { rehearsalCore, rehearsalProtocolTreasury, rehearsalTreasuryReferenceBlock } from '../../config/base-sepolia-rehearsal.js';

export const phaseTuple = 'tuple(uint8 kind,uint64 start,uint64 end,uint32 allocation,uint32 walletLimit,uint256 price,bytes32 merkleRoot,bool enabled,bool rollover,uint8 priceSource,bool fallbackEnabled,uint256 fallbackPrice)';
const launch = new Interface(['function addPhase(' + phaseTuple + ' config)', 'function lockConfiguration()']);

// These are untargeted calls for review. Constructor terms and the release address
// are verified separately. Allowlist proofs depend on the verified deployment address.
export function preparePhaseCallReview(draftJson, collection = null) {
    const draft = parseDraft(draftJson);
    if (hasAllowlistMint(draft) && !collection) throw new Error('Verify the created collection before exporting its allowlist phase call.');
    return phaseCallsForDraft(draft, collection);
}

function phaseCallsForDraft(draft, collection = null) {
    const firstWork = hasFirstWorkMint(draft);
    const allowlist = hasAllowlistMint(draft);
    if (!supportsPhaseCallReview(draft)) {
        throw new Error('Choose a Base Sepolia public auction followed by a public mint linked to its price, or one allowlist mint without a forge.');
    }
    const review = reviewConfig(draft);
    if (!review.contractCompatibility.compatible) {
        throw new Error((review.findings[0] || review.contractCompatibility.findings[0]).message);
    }
    const manifest = allowlist && collection ? createAllowlistManifest(collection, draft.phases[0].eligibility.memberText) : null;
    const phases = draft.phases.map((phase, index) => {
        const config = {
            kind: allowlist ? 1 : index === 1 ? 0 : firstWork ? 3 : 2,
            start: scheduleTimestamp(phase.startAt) / 1000,
            end: scheduleTimestamp(phase.endAt) / 1000,
            allocation: Number(phase.allocation),
            walletLimit: Number(phase.walletLimit),
            price: index === 0 ? parseEth(phase.pricing.priceEth).toString() : '0',
            merkleRoot: allowlist ? manifest?.root || null : ZeroHash,
            enabled: true,
            rollover: phase.unusedSupply === 'next',
            priceSource: index === 0 ? 0 : 1,
            fallbackEnabled: false,
            fallbackPrice: '0'
        };
        return { name: phase.name, config, data: config.merkleRoot ? launch.encodeFunctionData('addPhase', [config]) : null };
    });
    return { chainId: 84532, template: firstWork ? 'PartnerFirstWorkLaunch' : 'CollectionLaunch',
        collectionName: draft.name, maxSupply: Number(draft.maxSupply), metadataPrefix: draft.media.metadataBaseURI,
        phases, ...(allowlist && !manifest ? { allowlistStatus: 'Awaiting the verified collection address' } : {}),
        lock: { data: launch.encodeFunctionData('lockConfiguration') } };
}

function reviewAddress(value, label) {
    try {
        const address = getAddress(value);
        if (address !== ZeroAddress) return address;
    } catch { /* Supply the same field-specific error for all invalid inputs. */ }
    throw new Error(`Enter a valid non-zero ${label} address. Check the spelling and capitalization.`);
}

export function prepareDeploymentReview(draftJson, { checkOpeningTime = true } = {}) {
    const draft = parseDraft(draftJson);
    const calls = phaseCallsForDraft(draft);
    if (checkOpeningTime && calls.phases[0].config.start * 1000 <= Date.now()) {
        throw new Error('Choose a future opening time so the creator can lock the configuration before bidding starts.');
    }
    const details = draft.deploymentReview || {};
    const symbol = details.symbol?.trim();
    if (!symbol) throw new Error('Enter the NFT symbol to include in the deployment review.');
    const creator = reviewAddress(details.creator, 'creator wallet');
    const inputs = [
        ['name_', calls.collectionName], ['symbol_', symbol], ['metadataPrefix_', calls.metadataPrefix],
        ['maxSupply_', calls.maxSupply], ['creator_', creator], ['protocolReceiver_', rehearsalProtocolTreasury]
    ];
    if (!hasFirstWorkMint(draft)) {
        const beneficiary = draft.creatorEarnings.recipients[0]?.address || details.royaltyReceiver;
        inputs.push(['royaltyReceiver_', reviewAddress(beneficiary, 'royalty receiver')], ['royaltyBps_', Number(draft.creatorEarnings.bps)]);
    }
    inputs.push(['registry_', rehearsalCore]);
    return { ...calls, status: 'unsigned-review', treasuryReferenceBlock: rehearsalTreasuryReferenceBlock,
        constructorInputs: inputs.map(([name, value]) => ({ name, value })) };
}

// Mirrors the ConfigurationLocked event. Rebuild from the original draft because
// a valid retry or late close can move the live schedule after publication.
export function expectedPhaseCommitment(chainId, collectionAddress, phases) {
    return keccak256(AbiCoder.defaultAbiCoder().encode(
        ['uint256', 'address', phaseTuple + '[]', 'address'],
        [chainId, collectionAddress, phases.map(phase => phase.config), ZeroAddress]
    ));
}
