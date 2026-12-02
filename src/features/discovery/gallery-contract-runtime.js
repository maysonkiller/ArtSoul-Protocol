import '../../ui/components/index.js';
import { installPublicContractRuntime } from './public-contract-runtime.js?v=3';

installPublicContractRuntime(() => import('../../index.js'));
