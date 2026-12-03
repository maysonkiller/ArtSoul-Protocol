import '../../ui/components/index.js';
import { installPublicContractRuntime } from './public-contract-runtime.js?v=5';

installPublicContractRuntime(() => import('../../index.js'));
