import '../../ui/components/index.js';
import { installPublicContractRuntime } from './public-contract-runtime.js?v=2';

installPublicContractRuntime(() => import('../../index.js'));
