import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/provision-sweep.js';

export default withLambda(legacy.handler);
