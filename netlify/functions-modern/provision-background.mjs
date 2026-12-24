import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/provision-background.js';

export default withLambda(legacy.handler);
