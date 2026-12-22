import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/board.js';

export default withLambda(legacy.handler);
