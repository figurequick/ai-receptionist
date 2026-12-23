import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/data-backup.js';

export default withLambda(legacy.handler);
