import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/retell-transfer.js';

export default withLambda(legacy.handler);
