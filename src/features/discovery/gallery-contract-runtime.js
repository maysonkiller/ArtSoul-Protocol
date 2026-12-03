import '../../ui/components/index.js';
import { installPublicContractRuntime } from './public-contract-runtime.js?v=4';

installPublicContractRuntime(() => import('../../index.js'));
